import type { Locale } from '../../i18n/dictionaries';
import {
  parseJsonFromAi,
  routeGeminiRequest,
  type GeminiPart,
} from '../../lib/ai/geminiRouter';
import {
  createBoxMicroThumbnail,
  type CompressedImageResult,
} from '../../lib/media/imageCompressor';
import { ensureAnonymousSession, supabase } from '../../lib/supabase/client';

export type InventoryZone = 'basement' | 'garage' | 'attic' | 'shed' | 'home';

export interface InventoryItem {
  id: string;
  nameDe: string;
  namePl: string;
  quantity: string;
  tagsDe: string[];
  tagsPl: string[];
  borrowed: boolean;
  borrowedNote: string;
}

export interface InventoryBoxRecord {
  id: string;
  boxCode: string;
  locationZone: InventoryZone;
  shelfLabel: string;
  thumbDataUrl: string;
  titleDe: string;
  titlePl: string;
  notes: string;
  items: InventoryItem[];
  updatedAt: string;
  createdAt: string;
  pendingSync: boolean;
}

interface OutboxMutation {
  id: string;
  op: 'upsert' | 'delete';
  box?: InventoryBoxRecord;
  queuedAt: string;
}

interface RawBoxAiPayload {
  boxCode?: unknown;
  titleDe?: unknown;
  titlePl?: unknown;
  notes?: unknown;
  items?: unknown;
}

interface RawAppendItemsAiPayload {
  items?: unknown;
}

interface SupabaseInventoryRow {
  id: string;
  household_id: string;
  created_by: string;
  box_code: string;
  location_zone: string;
  shelf_label?: string;
  thumb_data_url?: string;
  title_de: string;
  title_pl: string;
  notes: string;
  items: unknown;
  updated_at: string;
  created_at: string;
}

const DB_NAME = 'domiq-inventory-db';
const DB_VERSION = 1;
const BOXES_STORE = 'boxes';
const OUTBOX_STORE = 'sync-outbox';
const MAX_THUMB_DATA_URL_LENGTH = 40000;

const VALID_ZONES = new Set<InventoryZone>([
  'basement',
  'garage',
  'attic',
  'shed',
  'home',
]);

const ZONE_PREFIXES: Record<InventoryZone, string> = {
  basement: 'K-01',
  garage: 'G-01',
  attic: 'D-01',
  shed: 'S-01',
  home: 'H-01',
};

const ZONE_SEARCH_TERMS: Record<InventoryZone, string> = {
  basement: 'basement keller piwnica',
  garage: 'garage garaz',
  attic: 'attic dachboden strych',
  shed: 'shed gartenhaus schuppen domek ogrodowy',
  home: 'home haus wohnung dom mieszkanie',
};

const memoryBoxesFallback = new Map<string, InventoryBoxRecord>();
const memoryOutboxFallback = new Map<string, OutboxMutation>();

export function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  const variant = ((Math.floor(Math.random() * 4) + 8) << 12 | Math.floor(Math.random() * 0x1000))
    .toString(16)
    .padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${variant}-${hex()}${hex()}${hex()}`;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sanitizeThumbDataUrl(value: unknown): string {
  const clean = asTrimmedString(value);
  if (
    !clean ||
    clean.length > MAX_THUMB_DATA_URL_LENGTH ||
    !clean.startsWith('data:image/')
  ) {
    return '';
  }
  return clean;
}

function normalizeZone(value: unknown): InventoryZone {
  const str = asTrimmedString(value) as InventoryZone;
  return VALID_ZONES.has(str) ? str : 'basement';
}

function normalizeTagList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const tags: string[] = [];
  for (const entry of value) {
    const clean = asTrimmedString(entry);
    if (clean && !tags.includes(clean) && tags.length < 8) {
      tags.push(clean);
    }
  }
  return tags;
}

function normalizeItems(rawItems: unknown): InventoryItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }
  const result: InventoryItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const nameDe = asTrimmedString(rec.nameDe);
    const namePl = asTrimmedString(rec.namePl);
    if (!nameDe && !namePl) {
      continue;
    }
    const id = asTrimmedString(rec.id) || createUuid();
    result.push({
      id,
      nameDe: nameDe || namePl,
      namePl: namePl || nameDe,
      quantity: asTrimmedString(rec.quantity) || '1x',
      tagsDe: normalizeTagList(rec.tagsDe),
      tagsPl: normalizeTagList(rec.tagsPl),
      borrowed: Boolean(rec.borrowed),
      borrowedNote: asTrimmedString(rec.borrowedNote),
    });
  }
  return result;
}

function normalizeBoxRecord(raw: InventoryBoxRecord): InventoryBoxRecord {
  return {
    ...raw,
    shelfLabel: asTrimmedString(raw.shelfLabel),
    thumbDataUrl: sanitizeThumbDataUrl(raw.thumbDataUrl),
  };
}

function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export async function analyzeBoxPhoto(params: {
  locale: Locale;
  images?: ReadonlyArray<CompressedImageResult>;
  image?: CompressedImageResult;
  locationZone: InventoryZone;
  boxCodeHint?: string;
  note?: string;
}): Promise<Omit<InventoryBoxRecord, 'id' | 'updatedAt' | 'createdAt' | 'pendingSync'>> {
  const photos: Array<CompressedImageResult> =
    params.images && params.images.length > 0
      ? [...params.images]
      : params.image
        ? [params.image]
        : [];

  if (photos.length === 0) {
    throw new Error('At least one photo is required for inventory analysis');
  }

  const suggestedCode = params.boxCodeHint?.trim() || ZONE_PREFIXES[params.locationZone];
  const systemInstruction = [
    'You are DomIQ Forensic Inventory Tagger performing an exhaustive, high-resolution visual audit of storage boxes, cluttered drawers, basement shelves, garage racks, tool walls, or attic containers.',
    'Generate BOTH German (De) AND Polish (Pl) titles, item names, and search synonyms simultaneously for instant cross-language household search.',
    'SYSTEMATIC 5-ZONE SPATIAL SCAN PROTOCOL:',
    '1. For EVERY attached photo, mentally divide the image into 5 spatial zones: Top-Left, Top-Right, Center, Bottom-Left, and Bottom-Right.',
    '2. Scan every zone methodically — including background edges, recessed corners, compartments, dividers, transparent bags, and partially occluded items.',
    '3. Explicitly identify small and easy-to-miss items: cables, adapters, plugs, batteries, drill bits, screws, dowels/anchors, washers, zip ties, tape, glue, pens, markers, scissors, utility knives, chargers, measuring tapes, small tools, spare parts, and packaging.',
    '4. NEVER stop after 5 or 6 prominent foreground items. Extract EVERY distinct visible item or homogeneous set (up to 40 items total).',
    '5. Estimate realistic visible quantities (e.g. "1x", "2x", "approx. 6x", "1 set", "1 pack"). Do not hallucinate items hidden inside opaque closed boxes.',
    'MULTI-ANGLE CROSS-REFERENCE & DEDUPLICATION:',
    '- When 2 or 3 photos show the same drawer, shelf, or box from different angles or close-ups, cross-reference them carefully.',
    '- Deduplicate identical physical objects appearing across multiple photos so each real item is listed ONCE with its accurate quantity.',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):',
    '{',
    '  "boxCode": string,',
    '  "titleDe": string,',
    '  "titlePl": string,',
    '  "notes": string,',
    '  "items": [',
    '    {',
    '      "nameDe": string,',
    '      "namePl": string,',
    '      "quantity": string,',
    '      "tagsDe": string[],',
    '      "tagsPl": string[]',
    '    }',
    '  ]',
    '}',
    'Rules:',
    `- Use "${suggestedCode}" as boxCode unless a handwritten or printed label on the box clearly shows another short code.`,
    '- List EVERY distinct clearly identifiable object or homogeneous set (up to 40 items).',
    '- Add 2 to 4 concise German synonyms in tagsDe and 2 to 4 concise Polish synonyms in tagsPl per item.',
    `- Write "notes" concisely in ${params.locale === 'pl' ? 'Polish' : 'German'} (or "" if nothing special).`,
  ].join('\n');

  const inlineImageParts: GeminiPart[] = photos.map((photo) => ({
    inlineData: {
      mimeType: photo.mimeType,
      data: photo.base64Data,
    },
  }));

  const extraNote = params.note?.trim();
  const photoLabel = `${photos.length} photo${photos.length === 1 ? '' : 's'}`;
  const userText = extraNote
    ? `Zone: ${params.locationZone}. Attached: ${photoLabel}. Context: ${extraNote}. Inspect all 5 spatial zones in every photo, extract every distinct visible item bilingually (DE + PL), and deduplicate identical items across angles.`
    : `Zone: ${params.locationZone}. Attached: ${photoLabel}. Inspect all 5 spatial zones in every photo, extract every distinct visible item bilingually (DE + PL), and deduplicate identical items across angles.`;

  const response = await routeGeminiRequest({
    module: 'inventory',
    locale: params.locale,
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [...inlineImageParts, { text: userText }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 4096,
    },
  });

  const parsed = parseJsonFromAi<RawBoxAiPayload>(response.text);
  const boxCode =
    params.boxCodeHint?.trim() ||
    asTrimmedString(parsed.boxCode) ||
    suggestedCode;
  const titleDe = asTrimmedString(parsed.titleDe) || `Box ${boxCode}`;
  const titlePl = asTrimmedString(parsed.titlePl) || `Pudełko ${boxCode}`;

  return {
    boxCode,
    locationZone: params.locationZone,
    shelfLabel: '',
    thumbDataUrl: '',
    titleDe,
    titlePl,
    notes: asTrimmedString(parsed.notes),
    items: normalizeItems(parsed.items),
  };
}

export async function appendBoxPhotoItems(params: {
  locale: Locale;
  images: ReadonlyArray<CompressedImageResult>;
  existingBox: InventoryBoxRecord;
}): Promise<{ addedItems: Array<InventoryItem>; updatedThumbDataUrl?: string }> {
  if (params.images.length === 0) {
    throw new Error('At least one photo is required to append box items');
  }

  const existingListSummary =
    params.existingBox.items.length > 0
      ? params.existingBox.items
          .map((item) => `- ${item.nameDe} / ${item.namePl}`)
          .join('\n')
      : '(currently empty)';

  const systemInstruction = [
    'You are DomIQ Forensic Inventory Delta Tagger comparing new photos of a storage box or drawer against its existing inventory list.',
    'SYSTEMATIC 5-ZONE SPATIAL SCAN PROTOCOL:',
    '- Mentally divide every attached photo into 5 spatial zones (Top-Left, Top-Right, Center, Bottom-Left, Bottom-Right) including corners, dividers, transparent bags, and small accessories.',
    '- Carefully compare every visible object against the existing box items list provided by the user.',
    '- Return ONLY newly visible items that are NOT already present in the existing box list (do NOT repeat existing items, even under a synonym or slightly different phrasing).',
    '- Generate BOTH German (nameDe) and Polish (namePl) names plus 2 to 4 concise tags in tagsDe and tagsPl for each new item.',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):',
    '{',
    '  "items": [',
    '    {',
    '      "nameDe": string,',
    '      "namePl": string,',
    '      "quantity": string,',
    '      "tagsDe": string[],',
    '      "tagsPl": string[]',
    '    }',
    '  ]',
    '}',
    '- If no genuinely new items are visible, return { "items": [] }.',
  ].join('\n');

  const inlineImageParts: GeminiPart[] = params.images.map((photo) => ({
    inlineData: {
      mimeType: photo.mimeType,
      data: photo.base64Data,
    },
  }));

  const photoLabel = `${params.images.length} photo${params.images.length === 1 ? '' : 's'}`;
  const userText = [
    `Box: ${params.existingBox.boxCode} (${params.existingBox.titleDe} / ${params.existingBox.titlePl}).`,
    `Attached: ${photoLabel}.`,
    'Existing items already recorded in this box (DO NOT include these again):',
    existingListSummary,
    'Scan all 5 spatial zones across all attached photos and return ONLY newly visible items in JSON.',
  ].join('\n');

  const response = await routeGeminiRequest({
    module: 'inventory',
    locale: params.locale,
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [...inlineImageParts, { text: userText }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 4096,
    },
  });

  const parsed = parseJsonFromAi<RawAppendItemsAiPayload>(response.text);
  const candidateItems = normalizeItems(parsed.items);

  const existingKeys = new Set<string>();
  for (const existing of params.existingBox.items) {
    const deKey = normalizeSearchText(existing.nameDe);
    const plKey = normalizeSearchText(existing.namePl);
    if (deKey) existingKeys.add(deKey);
    if (plKey) existingKeys.add(plKey);
  }

  const addedItems: Array<InventoryItem> = [];
  for (const item of candidateItems) {
    const deKey = normalizeSearchText(item.nameDe);
    const plKey = normalizeSearchText(item.namePl);
    if ((deKey && existingKeys.has(deKey)) || (plKey && existingKeys.has(plKey))) {
      continue;
    }
    if (deKey) existingKeys.add(deKey);
    if (plKey) existingKeys.add(plKey);
    addedItems.push(item);
  }

  let updatedThumbDataUrl: string | undefined;
  const firstPhoto = params.images.at(0);
  if (!sanitizeThumbDataUrl(params.existingBox.thumbDataUrl) && firstPhoto) {
    const generated = await createBoxMicroThumbnail(firstPhoto.previewUrl);
    if (generated) {
      updatedThumbDataUrl = generated;
    }
  }

  return {
    addedItems,
    ...(updatedThumbDataUrl ? { updatedThumbDataUrl } : {}),
  };
}

function openInventoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BOXES_STORE)) {
        db.createObjectStore(BOXES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Inventory IndexedDB open failed'));
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB getAll failed'));
  });
}

function idbPut(db: IDBDatabase, storeName: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('IndexedDB put failed'));
  });
}

function idbDelete(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('IndexedDB delete failed'));
  });
}

async function readAllLocalBoxes(): Promise<InventoryBoxRecord[]> {
  try {
    const db = await openInventoryDb();
    try {
      const rows = await idbGetAll<InventoryBoxRecord>(db, BOXES_STORE);
      return sortBoxes(rows.map(normalizeBoxRecord));
    } finally {
      db.close();
    }
  } catch {
    return sortBoxes(Array.from(memoryBoxesFallback.values()).map(normalizeBoxRecord));
  }
}

async function putLocalBox(box: InventoryBoxRecord): Promise<void> {
  const normalized = normalizeBoxRecord(box);
  memoryBoxesFallback.set(normalized.id, normalized);
  try {
    const db = await openInventoryDb();
    try {
      await idbPut(db, BOXES_STORE, normalized);
    } finally {
      db.close();
    }
  } catch {
    // Memory fallback bereits aktualisiert
  }
}

async function deleteLocalBox(boxId: string): Promise<void> {
  memoryBoxesFallback.delete(boxId);
  try {
    const db = await openInventoryDb();
    try {
      await idbDelete(db, BOXES_STORE, boxId);
    } finally {
      db.close();
    }
  } catch {
    // Memory fallback bereits aktualisiert
  }
}

async function readOutbox(): Promise<OutboxMutation[]> {
  try {
    const db = await openInventoryDb();
    try {
      return await idbGetAll<OutboxMutation>(db, OUTBOX_STORE);
    } finally {
      db.close();
    }
  } catch {
    return Array.from(memoryOutboxFallback.values());
  }
}

async function putOutbox(mutation: OutboxMutation): Promise<void> {
  memoryOutboxFallback.set(mutation.id, mutation);
  try {
    const db = await openInventoryDb();
    try {
      await idbPut(db, OUTBOX_STORE, mutation);
    } finally {
      db.close();
    }
  } catch {
    // Memory fallback bereits aktualisiert
  }
}

async function removeOutbox(id: string): Promise<void> {
  memoryOutboxFallback.delete(id);
  try {
    const db = await openInventoryDb();
    try {
      await idbDelete(db, OUTBOX_STORE, id);
    } finally {
      db.close();
    }
  } catch {
    // Memory fallback bereits aktualisiert
  }
}

function sortBoxes(boxes: InventoryBoxRecord[]): InventoryBoxRecord[] {
  return [...boxes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function mapSupabaseRow(row: SupabaseInventoryRow): InventoryBoxRecord {
  return {
    id: row.id,
    boxCode: row.box_code,
    locationZone: normalizeZone(row.location_zone),
    shelfLabel: asTrimmedString(row.shelf_label),
    thumbDataUrl: sanitizeThumbDataUrl(row.thumb_data_url),
    titleDe: row.title_de,
    titlePl: row.title_pl,
    notes: row.notes ?? '',
    items: normalizeItems(row.items),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    pendingSync: false,
  };
}

async function pushBoxUpsertToSupabase(
  box: InventoryBoxRecord,
  householdId: string,
): Promise<boolean> {
  try {
    const session = await ensureAnonymousSession();
    const { error } = await supabase
      .from('household_inventory_boxes')
      .upsert(
        {
          id: box.id,
          household_id: householdId,
          created_by: session.user.id,
          box_code: box.boxCode,
          location_zone: box.locationZone,
          shelf_label: box.shelfLabel,
          thumb_data_url: box.thumbDataUrl,
          title_de: box.titleDe,
          title_pl: box.titlePl,
          notes: box.notes,
          items: box.items,
          updated_at: box.updatedAt,
          created_at: box.createdAt,
        },
        { onConflict: 'id' },
      );

    return !error;
  } catch {
    return false;
  }
}

async function pushBoxDeleteToSupabase(
  boxId: string,
  householdId: string,
): Promise<boolean> {
  try {
    await ensureAnonymousSession();
    const { error } = await supabase
      .from('household_inventory_boxes')
      .delete()
      .eq('id', boxId)
      .eq('household_id', householdId);

    return !error;
  } catch {
    return false;
  }
}

export async function flushInventoryOutbox(
  householdId: string | null,
): Promise<number> {
  if (!householdId || navigator.onLine === false) {
    return 0;
  }

  const queue = await readOutbox();
  if (queue.length === 0) {
    return 0;
  }

  let flushed = 0;
  for (const mutation of queue) {
    if (mutation.op === 'upsert' && mutation.box) {
      const normalized = normalizeBoxRecord(mutation.box);
      const ok = await pushBoxUpsertToSupabase(normalized, householdId);
      if (ok) {
        await removeOutbox(mutation.id);
        await putLocalBox({ ...normalized, pendingSync: false });
        flushed += 1;
      }
    } else if (mutation.op === 'delete') {
      const ok = await pushBoxDeleteToSupabase(mutation.id, householdId);
      if (ok) {
        await removeOutbox(mutation.id);
        flushed += 1;
      }
    }
  }

  return flushed;
}

export async function loadInventoryBoxes(
  householdId: string | null,
): Promise<InventoryBoxRecord[]> {
  const localBoxes = await readAllLocalBoxes();

  if (!householdId || navigator.onLine === false) {
    return localBoxes;
  }

  await flushInventoryOutbox(householdId);

  try {
    await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_inventory_boxes')
      .select('*')
      .eq('household_id', householdId)
      .order('updated_at', { ascending: false });

    if (error || !Array.isArray(data)) {
      return await readAllLocalBoxes();
    }

    const outboxAfterFlush = await readOutbox();
    const deletedIds = new Set(
      outboxAfterFlush.filter((m) => m.op === 'delete').map((m) => m.id),
    );
    const pendingUpserts = new Map<string, InventoryBoxRecord>();
    for (const m of outboxAfterFlush) {
      if (m.op === 'upsert' && m.box) {
        pendingUpserts.set(m.id, normalizeBoxRecord(m.box));
      }
    }

    const cloudBoxes = (data as SupabaseInventoryRow[])
      .map(mapSupabaseRow)
      .filter((box) => !deletedIds.has(box.id));

    const mergedMap = new Map<string, InventoryBoxRecord>();
    for (const cloudBox of cloudBoxes) {
      mergedMap.set(cloudBox.id, cloudBox);
    }
    for (const [id, pendingBox] of pendingUpserts.entries()) {
      mergedMap.set(id, pendingBox);
    }

    const previousLocal = await readAllLocalBoxes();
    for (const oldBox of previousLocal) {
      if (!mergedMap.has(oldBox.id)) {
        await deleteLocalBox(oldBox.id);
      }
    }
    for (const box of mergedMap.values()) {
      await putLocalBox(box);
    }

    return sortBoxes(Array.from(mergedMap.values()));
  } catch {
    return await readAllLocalBoxes();
  }
}

export async function saveInventoryBox(
  box: InventoryBoxRecord,
  householdId: string | null,
): Promise<InventoryBoxRecord> {
  const now = new Date().toISOString();
  const validId = isUuid(box.id) ? box.id : createUuid();

  const normalizedBox: InventoryBoxRecord = {
    ...box,
    id: validId,
    boxCode: box.boxCode.trim() || ZONE_PREFIXES[box.locationZone],
    locationZone: normalizeZone(box.locationZone),
    shelfLabel: (box.shelfLabel ?? '').trim(),
    thumbDataUrl: sanitizeThumbDataUrl(box.thumbDataUrl),
    titleDe: box.titleDe.trim() || `Box ${box.boxCode}`,
    titlePl: box.titlePl.trim() || `Pudełko ${box.boxCode}`,
    notes: box.notes.trim(),
    createdAt: box.createdAt || now,
    updatedAt: now,
    pendingSync: Boolean(householdId),
  };

  await putLocalBox(normalizedBox);

  if (!householdId) {
    return { ...normalizedBox, pendingSync: false };
  }

  if (navigator.onLine !== false) {
    const synced = await pushBoxUpsertToSupabase(normalizedBox, householdId);
    if (synced) {
      const cleanBox: InventoryBoxRecord = { ...normalizedBox, pendingSync: false };
      await removeOutbox(cleanBox.id);
      await putLocalBox(cleanBox);
      return cleanBox;
    }
  }

  await putOutbox({
    id: normalizedBox.id,
    op: 'upsert',
    box: normalizedBox,
    queuedAt: now,
  });

  return normalizedBox;
}

export async function deleteInventoryBox(
  boxId: string,
  householdId: string | null,
): Promise<void> {
  await deleteLocalBox(boxId);

  if (!householdId) {
    await removeOutbox(boxId);
    return;
  }

  if (navigator.onLine !== false) {
    const deleted = await pushBoxDeleteToSupabase(boxId, householdId);
    if (deleted) {
      await removeOutbox(boxId);
      return;
    }
  }

  await putOutbox({
    id: boxId,
    op: 'delete',
    queuedAt: new Date().toISOString(),
  });
}

export function matchesInventorySearch(
  box: InventoryBoxRecord,
  query: string,
): { boxMatches: boolean; matchingItemIds: Set<string> } {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return { boxMatches: true, matchingItemIds: new Set() };
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const boxMetaHaystack = normalizeSearchText(
    [
      box.boxCode,
      box.shelfLabel ?? '',
      box.titleDe,
      box.titlePl,
      box.notes,
      ZONE_SEARCH_TERMS[box.locationZone],
    ].join(' '),
  );

  const matchingItemIds = new Set<string>();
  const itemHaystacks: string[] = [];

  for (const item of box.items) {
    const itemText = normalizeSearchText(
      [
        item.nameDe,
        item.namePl,
        item.quantity,
        item.borrowedNote,
        ...item.tagsDe,
        ...item.tagsPl,
      ].join(' '),
    );
    itemHaystacks.push(itemText);

    const combinedWithBox = `${boxMetaHaystack} ${itemText}`;
    if (tokens.every((token) => combinedWithBox.includes(token))) {
      matchingItemIds.add(item.id);
    }
  }

  if (matchingItemIds.size > 0) {
    return { boxMatches: true, matchingItemIds };
  }

  const fullBoxHaystack = `${boxMetaHaystack} ${itemHaystacks.join(' ')}`;
  const boxMatches = tokens.every((token) => fullBoxHaystack.includes(token));
  return { boxMatches, matchingItemIds };
}