import type { Locale } from '../../i18n/dictionaries';
import { parseJsonFromAi, routeGeminiRequest } from '../../lib/ai/geminiRouter';
import { ensureAnonymousSession, supabase } from '../../lib/supabase/client';
import {
  computeWarrantyStatus,
  type ApplianceRecord,
} from '../diagnostics/applianceService';
import {
  createUuid,
  isUuid,
  matchesInventorySearch,
  type InventoryBoxRecord,
} from '../inventory/inventoryService';
import type { SavedReceiptRecord } from '../receipts/receiptsService';
import type { MeterReadingRecord } from './meterService';

export interface ShoppingItemRecord {
  id: string;
  nameDe: string;
  namePl: string;
  quantity: string;
  category: string;
  checked: boolean;
  updatedAt: string;
  createdAt: string;
  syncedToCloud: boolean;
}

export interface InstantBoxHit {
  box: InventoryBoxRecord;
  matchedItemLabels: string[];
}

export interface InstantReceiptHit {
  receipt: SavedReceiptRecord;
  matchedItemNames: string[];
}

export interface InstantSearchResult {
  boxHits: InstantBoxHit[];
  receiptHits: InstantReceiptHit[];
  applianceHits: ApplianceRecord[];
  meterHits: MeterReadingRecord[];
}

export interface FrequentSuggestion {
  key: string;
  nameDe: string;
  namePl: string;
  count: number;
}

interface SupabaseShoppingRow {
  id: string;
  household_id: string;
  created_by: string;
  name_de: string;
  name_pl: string;
  quantity: string;
  category: string;
  checked: boolean;
  updated_at: string;
  created_at: string;
}

interface RawTranslationsPayload {
  translations?: unknown;
}

const SHOPPING_CACHE_KEY = 'domiq:shopping:cache';
const MAX_CACHED_SHOPPING = 150;

const COMMON_BILINGUAL_PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  ['Milch', 'Mleko', 'groceries'],
  ['Brot', 'Chleb', 'groceries'],
  ['Brötchen', 'Bułki', 'groceries'],
  ['Butter', 'Masło', 'groceries'],
  ['Eier', 'Jajka', 'groceries'],
  ['Käse', 'Ser', 'groceries'],
  ['Wasser', 'Woda', 'groceries'],
  ['Kaffee', 'Kawa', 'groceries'],
  ['Tee', 'Herbata', 'groceries'],
  ['Zucker', 'Cukier', 'groceries'],
  ['Mehl', 'Mąka', 'groceries'],
  ['Öl', 'Olej', 'groceries'],
  ['Äpfel', 'Jabłka', 'groceries'],
  ['Bananen', 'Banany', 'groceries'],
  ['Kartoffeln', 'Ziemniaki', 'groceries'],
  ['Zwiebeln', 'Cebula', 'groceries'],
  ['Tomaten', 'Pomidory', 'groceries'],
  ['Gurke', 'Ogórek', 'groceries'],
  ['Hähnchen', 'Kurczak', 'groceries'],
  ['Toilettenpapier', 'Papier toaletowy', 'drugstore'],
  ['Küchenrolle', 'Ręcznik papierowy', 'household'],
  ['Spülmittel', 'Płyn do naczyń', 'household'],
  ['Waschmittel', 'Proszek do prania', 'household'],
  ['Müllbeutel', 'Worki na śmieci', 'household'],
  ['Batterien', 'Baterie', 'diy_home'],
] as const;

function normalizeFold(input: string): string {
  return input
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sortShoppingItems(items: ShoppingItemRecord[]): ShoppingItemRecord[] {
  return [...items].sort((a, b) => {
    if (a.checked !== b.checked) {
      return a.checked ? 1 : -1;
    }
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function readShoppingCache(): ShoppingItemRecord[] {
  try {
    const raw = window.localStorage.getItem(SHOPPING_CACHE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const records: ShoppingItemRecord[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const id = asTrimmedString(rec.id);
      if (!id) {
        continue;
      }
      const nameDe = asTrimmedString(rec.nameDe);
      const namePl = asTrimmedString(rec.namePl);
      if (!nameDe && !namePl) {
        continue;
      }
      records.push({
        id,
        nameDe: nameDe || namePl,
        namePl: namePl || nameDe,
        quantity: asTrimmedString(rec.quantity) || '1x',
        category: asTrimmedString(rec.category) || 'other',
        checked: Boolean(rec.checked),
        updatedAt: asTrimmedString(rec.updatedAt) || new Date().toISOString(),
        createdAt: asTrimmedString(rec.createdAt) || new Date().toISOString(),
        syncedToCloud: Boolean(rec.syncedToCloud),
      });
    }
    return sortShoppingItems(records).slice(0, MAX_CACHED_SHOPPING);
  } catch {
    return [];
  }
}

function writeShoppingCache(items: ShoppingItemRecord[]): void {
  try {
    const sorted = sortShoppingItems(items).slice(0, MAX_CACHED_SHOPPING);
    window.localStorage.setItem(SHOPPING_CACHE_KEY, JSON.stringify(sorted));
  } catch {
    // Safari Private Mode oder Quota-Limit still ignorieren
  }
}

function mapSupabaseShoppingRow(row: SupabaseShoppingRow): ShoppingItemRecord {
  return {
    id: row.id,
    nameDe: row.name_de,
    namePl: row.name_pl,
    quantity: row.quantity || '1x',
    category: row.category || 'other',
    checked: Boolean(row.checked),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    syncedToCloud: true,
  };
}

function resolvePairFromDictionary(
  text: string,
): { nameDe: string; namePl: string; category: string } | null {
  const folded = normalizeFold(text);
  if (!folded) {
    return null;
  }
  for (const [deName, plName, category] of COMMON_BILINGUAL_PAIRS) {
    if (normalizeFold(deName) === folded || normalizeFold(plName) === folded) {
      return { nameDe: deName, namePl: plName, category };
    }
  }
  return null;
}

function resolveBilingualInput(
  rawName: string,
  locale: Locale,
): { nameDe: string; namePl: string; category: string } {
  const trimmed = rawName.trim();
  const slashIndex = trimmed.indexOf(' / ');
  if (slashIndex !== -1) {
    const left = trimmed.slice(0, slashIndex).trim();
    const right = trimmed.slice(slashIndex + 3).trim();
    if (left && right) {
      const fromLeft = resolvePairFromDictionary(left);
      if (fromLeft) {
        return fromLeft;
      }
      const fromRight = resolvePairFromDictionary(right);
      if (fromRight) {
        return fromRight;
      }
      return locale === 'pl'
        ? { nameDe: right, namePl: left, category: 'other' }
        : { nameDe: left, namePl: right, category: 'other' };
    }
  }

  const fromDict = resolvePairFromDictionary(trimmed);
  if (fromDict) {
    return fromDict;
  }

  return {
    nameDe: trimmed,
    namePl: trimmed,
    category: 'other',
  };
}

async function persistNewShoppingItem(params: {
  nameDe: string;
  namePl: string;
  quantity: string;
  category: string;
  householdId: string | null;
}): Promise<ShoppingItemRecord> {
  const now = new Date().toISOString();
  const localItem: ShoppingItemRecord = {
    id: createUuid(),
    nameDe: params.nameDe,
    namePl: params.namePl,
    quantity: params.quantity.trim() || '1x',
    category: params.category || 'other',
    checked: false,
    updatedAt: now,
    createdAt: now,
    syncedToCloud: false,
  };

  const current = readShoppingCache();
  writeShoppingCache([localItem, ...current]);

  if (!params.householdId || navigator.onLine === false) {
    return localItem;
  }

  try {
    const session = await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_shopping_items')
      .upsert(
        {
          id: localItem.id,
          household_id: params.householdId,
          created_by: session.user.id,
          name_de: localItem.nameDe,
          name_pl: localItem.namePl,
          quantity: localItem.quantity,
          category: localItem.category,
          checked: localItem.checked,
          updated_at: localItem.updatedAt,
          created_at: localItem.createdAt,
        },
        { onConflict: 'id' },
      )
      .select('*')
      .single();

    if (error || !data) {
      return localItem;
    }

    const synced = mapSupabaseShoppingRow(data as SupabaseShoppingRow);
    const updated = readShoppingCache().map((entry) =>
      entry.id === localItem.id ? synced : entry,
    );
    writeShoppingCache(updated);
    return synced;
  } catch {
    return localItem;
  }
}

export async function loadShoppingItems(
  householdId: string | null,
): Promise<ShoppingItemRecord[]> {
  const localCache = readShoppingCache();
  if (!householdId || navigator.onLine === false) {
    return localCache;
  }

  try {
    const session = await ensureAnonymousSession();

    const unsynced = localCache.filter((item) => !item.syncedToCloud);
    for (const pending of unsynced) {
      const validId = isUuid(pending.id) ? pending.id : createUuid();
      await supabase.from('household_shopping_items').upsert(
        {
          id: validId,
          household_id: householdId,
          created_by: session.user.id,
          name_de: pending.nameDe,
          name_pl: pending.namePl,
          quantity: pending.quantity,
          category: pending.category,
          checked: pending.checked,
          updated_at: pending.updatedAt,
          created_at: pending.createdAt,
        },
        { onConflict: 'id' },
      );
    }

    const { data, error } = await supabase
      .from('household_shopping_items')
      .select('*')
      .eq('household_id', householdId)
      .order('checked', { ascending: true })
      .order('updated_at', { ascending: false });

    if (error || !Array.isArray(data)) {
      return localCache;
    }

    const cloudItems = (data as SupabaseShoppingRow[]).map(mapSupabaseShoppingRow);
    const cloudIds = new Set(cloudItems.map((c) => c.id));
    const remainingUnsynced = unsynced
      .filter((item) => !cloudIds.has(item.id))
      .map((item) => ({
        ...item,
        id: isUuid(item.id) ? item.id : createUuid(),
      }));

    const merged = sortShoppingItems([...remainingUnsynced, ...cloudItems]);
    writeShoppingCache(merged);
    return merged;
  } catch {
    return localCache;
  }
}

export async function addShoppingItem(params: {
  rawName: string;
  quantity: string;
  locale: Locale;
  householdId: string | null;
}): Promise<ShoppingItemRecord> {
  const cleanName = params.rawName.trim();
  if (!cleanName) {
    throw new Error('Shopping item name must not be empty');
  }

  const resolved = resolveBilingualInput(cleanName, params.locale);
  return persistNewShoppingItem({
    nameDe: resolved.nameDe,
    namePl: resolved.namePl,
    quantity: params.quantity,
    category: resolved.category,
    householdId: params.householdId,
  });
}

export async function addBilingualItemFromInventory(params: {
  nameDe: string;
  namePl: string;
  quantity?: string;
  householdId: string | null;
}): Promise<ShoppingItemRecord> {
  const cleanDe = params.nameDe.trim() || params.namePl.trim();
  const cleanPl = params.namePl.trim() || params.nameDe.trim();
  if (!cleanDe && !cleanPl) {
    throw new Error('Shopping item name must not be empty');
  }

  const fromDict =
    resolvePairFromDictionary(cleanDe) ?? resolvePairFromDictionary(cleanPl);

  return persistNewShoppingItem({
    nameDe: cleanDe,
    namePl: cleanPl,
    quantity: params.quantity?.trim() || '1x',
    category: fromDict ? fromDict.category : 'other',
    householdId: params.householdId,
  });
}

export async function toggleShoppingItem(
  item: ShoppingItemRecord,
  householdId: string | null,
): Promise<ShoppingItemRecord> {
  const now = new Date().toISOString();
  const nextLocal: ShoppingItemRecord = {
    ...item,
    checked: !item.checked,
    updatedAt: now,
    syncedToCloud: false,
  };

  const updatedCache = readShoppingCache().map((entry) =>
    entry.id === item.id ? nextLocal : entry,
  );
  writeShoppingCache(updatedCache);

  if (!householdId || navigator.onLine === false || !isUuid(item.id)) {
    return nextLocal;
  }

  try {
    await ensureAnonymousSession();
    const { error } = await supabase
      .from('household_shopping_items')
      .update({
        checked: nextLocal.checked,
        updated_at: nextLocal.updatedAt,
      })
      .eq('id', nextLocal.id)
      .eq('household_id', householdId);

    if (error) {
      return nextLocal;
    }

    const synced: ShoppingItemRecord = { ...nextLocal, syncedToCloud: true };
    writeShoppingCache(
      readShoppingCache().map((entry) => (entry.id === synced.id ? synced : entry)),
    );
    return synced;
  } catch {
    return nextLocal;
  }
}

export async function deleteShoppingItem(
  id: string,
  householdId: string | null,
): Promise<void> {
  const remaining = readShoppingCache().filter((entry) => entry.id !== id);
  writeShoppingCache(remaining);

  if (!householdId || navigator.onLine === false || !isUuid(id)) {
    return;
  }

  try {
    await ensureAnonymousSession();
    await supabase
      .from('household_shopping_items')
      .delete()
      .eq('id', id)
      .eq('household_id', householdId);
  } catch {
    // Offline-Löschung im lokalen Cache bereits vollzogen
  }
}

export async function clearCheckedShoppingItems(
  items: ShoppingItemRecord[],
  householdId: string | null,
): Promise<void> {
  const checkedIds = new Set(items.filter((i) => i.checked).map((i) => i.id));
  if (checkedIds.size === 0) {
    return;
  }

  const remaining = readShoppingCache().filter((entry) => !checkedIds.has(entry.id));
  writeShoppingCache(remaining);

  const checkedUuids = Array.from(checkedIds).filter(isUuid);
  if (!householdId || navigator.onLine === false || checkedUuids.length === 0) {
    return;
  }

  try {
    await ensureAnonymousSession();
    await supabase
      .from('household_shopping_items')
      .delete()
      .in('id', checkedUuids)
      .eq('household_id', householdId);
  } catch {
    // Offline-Bereinigung im lokalen Cache bereits vollzogen
  }
}

export function needsBilingualTranslation(item: ShoppingItemRecord): boolean {
  if (item.checked) {
    return false;
  }
  const de = item.nameDe.trim();
  const pl = item.namePl.trim();
  return !de || !pl || de.toLowerCase() === pl.toLowerCase();
}

export async function translateMissingShoppingNames(params: {
  items: ShoppingItemRecord[];
  locale: Locale;
  householdId: string | null;
}): Promise<ShoppingItemRecord[]> {
  const targets = params.items.filter(needsBilingualTranslation).slice(0, 25);
  if (targets.length === 0) {
    return params.items;
  }

  const systemInstruction = [
    'You are a concise German-Polish household grocery translator.',
    'Translate each item into natural everyday German (nameDe) and natural Polish (namePl).',
    'Return ONLY a single valid JSON object matching:',
    '{ "translations": [{ "id": string, "nameDe": string, "namePl": string }] }',
  ].join('\n');

  const inputPayload = targets.map((item) => ({
    id: item.id,
    text: item.nameDe || item.namePl,
  }));

  const response = await routeGeminiRequest({
    module: 'inventory',
    model: 'gemini-3.5-flash-lite',
    locale: params.locale,
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts: [{ text: JSON.stringify(inputPayload) }],
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 2048,
    },
  });

  const parsed = parseJsonFromAi<RawTranslationsPayload>(response.text);
  const translatedMap = new Map<string, { nameDe: string; namePl: string }>();

  if (Array.isArray(parsed.translations)) {
    for (const entry of parsed.translations) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const id = asTrimmedString(rec.id);
      const nameDe = asTrimmedString(rec.nameDe);
      const namePl = asTrimmedString(rec.namePl);
      if (id && nameDe && namePl) {
        translatedMap.set(id, { nameDe, namePl });
      }
    }
  }

  if (translatedMap.size === 0) {
    return params.items;
  }

  const now = new Date().toISOString();
  const nextItems = params.items.map((item) => {
    const tr = translatedMap.get(item.id);
    if (!tr) {
      return item;
    }
    return {
      ...item,
      nameDe: tr.nameDe,
      namePl: tr.namePl,
      updatedAt: now,
    };
  });

  writeShoppingCache(nextItems);

  if (params.householdId && navigator.onLine !== false) {
    try {
      const session = await ensureAnonymousSession();
      const updatedRows = nextItems.filter(
        (item) => translatedMap.has(item.id) && isUuid(item.id),
      );
      for (const row of updatedRows) {
        await supabase.from('household_shopping_items').upsert(
          {
            id: row.id,
            household_id: params.householdId,
            created_by: session.user.id,
            name_de: row.nameDe,
            name_pl: row.namePl,
            quantity: row.quantity,
            category: row.category,
            checked: row.checked,
            updated_at: row.updatedAt,
            created_at: row.createdAt,
          },
          { onConflict: 'id' },
        );
      }
      const syncedSet = new Set(updatedRows.map((r) => r.id));
      const syncedItems = nextItems.map((item) =>
        syncedSet.has(item.id) ? { ...item, syncedToCloud: true } : item,
      );
      writeShoppingCache(syncedItems);
      return syncedItems;
    } catch {
      return nextItems;
    }
  }

  return nextItems;
}

const BORROWED_KEYWORDS = [
  'verliehen',
  'ausgeliehen',
  'entnommen',
  'pozyczone',
  'wyjete',
  'borrowed',
] as const;

const WARRANTY_KEYWORDS = [
  'garantie',
  'gwarancja',
  'warranty',
  'seriennummer',
  'modell',
  'model',
] as const;

const ROOM_SEARCH_TERMS: Record<ApplianceRecord['roomZone'], string> = {
  kitchen: 'kitchen kuche kuchnia',
  bathroom: 'bathroom bad waschkuche lazienka pralnia',
  living: 'living wohnbereich salon pokoj',
  workshop: 'workshop keller werkstatt piwnica warsztat',
  garden: 'garden garten garage ogrod garaz',
};

const METER_SEARCH_TERMS: Record<MeterReadingRecord['meterType'], string> = {
  electricity: 'electricity strom prad kwh zahler zaehler licznik',
  gas: 'gas gaz m3 zahler zaehler licznik',
  water: 'water wasser woda m3 zahler zaehler licznik',
  heating: 'heating heizung warme waerme ogrzewanie cieplo kwh zahler zaehler licznik',
};

export function searchHouseholdInstant(
  query: string,
  boxes: InventoryBoxRecord[],
  receipts: SavedReceiptRecord[],
  appliances: ApplianceRecord[] = [],
  meters: MeterReadingRecord[] = [],
): InstantSearchResult {
  const foldedQuery = normalizeFold(query);
  if (!foldedQuery) {
    return { boxHits: [], receiptHits: [], applianceHits: [], meterHits: [] };
  }

  const tokens = foldedQuery.split(/\s+/).filter(Boolean);
  const asksBorrowed = tokens.some((tok) =>
    BORROWED_KEYWORDS.some((kw) => kw.includes(tok) || tok.includes(kw)),
  );
  const asksWarranty = tokens.some((tok) =>
    WARRANTY_KEYWORDS.some((kw) => kw.includes(tok) || tok.includes(kw)),
  );

  const boxHits: InstantBoxHit[] = [];
  for (const box of boxes) {
    if (asksBorrowed) {
      const borrowedItems = box.items.filter((i) => i.borrowed);
      if (borrowedItems.length > 0) {
        boxHits.push({
          box,
          matchedItemLabels: borrowedItems.map((i) =>
            i.borrowedNote ? `${i.nameDe} (${i.borrowedNote})` : i.nameDe,
          ),
        });
        continue;
      }
    }

    const match = matchesInventorySearch(box, query);
    if (!match.boxMatches) {
      continue;
    }

    const matchedItemLabels =
      match.matchingItemIds.size > 0
        ? box.items
            .filter((item) => match.matchingItemIds.has(item.id))
            .map((item) => `${item.nameDe} / ${item.namePl}`)
        : box.items.slice(0, 3).map((item) => `${item.nameDe} / ${item.namePl}`);

    boxHits.push({ box, matchedItemLabels });
  }

  const receiptHits: InstantReceiptHit[] = [];
  for (const receipt of receipts) {
    const receiptBase = normalizeFold(`${receipt.merchant} ${receipt.receiptDate}`);
    const matchedItemNames: string[] = [];

    for (const item of receipt.items) {
      const itemText = normalizeFold(item.name);
      const combined = `${receiptBase} ${itemText}`;
      if (tokens.every((tok) => combined.includes(tok))) {
        matchedItemNames.push(item.name);
      }
    }

    if (
      matchedItemNames.length > 0 ||
      tokens.every((tok) => receiptBase.includes(tok))
    ) {
      receiptHits.push({
        receipt,
        matchedItemNames: matchedItemNames.slice(0, 4),
      });
    }
  }

  const applianceHits: ApplianceRecord[] = [];
  for (const appliance of appliances) {
    const warranty = computeWarrantyStatus(
      appliance.purchaseDate,
      appliance.warrantyMonths,
    );

    if (asksWarranty && (warranty.status === 'active' || warranty.status === 'expiring')) {
      applianceHits.push(appliance);
      continue;
    }

    const applianceText = normalizeFold(
      [
        appliance.nameDe,
        appliance.namePl,
        appliance.brand,
        appliance.modelNumber,
        appliance.serialNumber,
        appliance.merchant,
        appliance.notes,
        ROOM_SEARCH_TERMS[appliance.roomZone],
      ].join(' '),
    );

    if (tokens.every((tok) => applianceText.includes(tok))) {
      applianceHits.push(appliance);
    }
  }

  const meterHits: MeterReadingRecord[] = [];
  const seenMeterTypes = new Set<string>();
  for (const meter of meters) {
    const meterText = normalizeFold(
      [
        METER_SEARCH_TERMS[meter.meterType],
        meter.meterNumber,
        String(meter.readingValue),
        meter.unit,
        meter.readingDate,
        meter.notes,
      ].join(' '),
    );

    if (
      tokens.every((tok) => meterText.includes(tok)) &&
      !seenMeterTypes.has(meter.meterType)
    ) {
      seenMeterTypes.add(meter.meterType);
      meterHits.push(meter);
    }
  }

  return {
    boxHits: boxHits.slice(0, 8),
    receiptHits: receiptHits.slice(0, 6),
    applianceHits: applianceHits.slice(0, 6),
    meterHits: meterHits.slice(0, 4),
  };
}

export async function askHouseholdAssistant(params: {
  query: string;
  locale: Locale;
  boxes: InventoryBoxRecord[];
  receipts: SavedReceiptRecord[];
  appliances?: ApplianceRecord[];
  meters?: MeterReadingRecord[];
}): Promise<string> {
  const cleanQuery = params.query.trim();
  if (!cleanQuery) {
    throw new Error('Query must not be empty');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';
  const systemInstruction = [
    'You are DomIQ Household Assistant. Answer questions about where tools/items are stored in basement/garage/home boxes, who borrowed items, appliance models/serials/warranties, utility meter readings (electricity, gas, water, heating), or when something was bought on recent receipts.',
    `Respond concisely and clearly in ${languageLabel} using plain text (max 4 short sentences).`,
    'If an item matches via German/Polish translation or synonym (e.g. Akkuschrauber = Wkrętarka), ALWAYS state the exact Box Code AND the exact shelf/drawer position (shelfLabel, if present), or the appliance model, meter value, or receipt date.',
    'If the answer is not in the provided inventory, appliance, meter, or receipt data, say so honestly.',
  ].join('\n');

  const boxSummary = params.boxes.slice(0, 35).map((box) => {
    const itemsText = box.items
      .slice(0, 20)
      .map((item) => {
        const borrowTag = item.borrowed
          ? ` [BORROWED${item.borrowedNote ? `: ${item.borrowedNote}` : ''}]`
          : '';
        return `${item.nameDe}/${item.namePl} (${item.quantity})${borrowTag}`;
      })
      .join('; ');
    const shelf = (box.shelfLabel ?? '').trim();
    const shelfPart = shelf ? ` | ${shelf}` : '';
    return `[${box.boxCode} | ${box.locationZone}${shelfPart}] ${box.titleDe} / ${box.titlePl}: ${itemsText}`;
  });

  const applianceSummary = (params.appliances ?? []).slice(0, 30).map((a) => {
    const warranty = computeWarrantyStatus(a.purchaseDate, a.warrantyMonths);
    const warrantyTag = warranty.expiresOn
      ? `warranty=${warranty.status} until ${warranty.expiresOn}`
      : `warranty=${warranty.status}`;
    return `${a.nameDe} / ${a.namePl} | ${a.brand} ${a.modelNumber} | S/N:${a.serialNumber || '-'} | room=${a.roomZone} | merchant=${a.merchant || '-'} | purchased=${a.purchaseDate || '-'} | ${warrantyTag}${a.notes ? ` | ${a.notes}` : ''}`;
  });

  const meterSummary = (params.meters ?? []).slice(0, 24).map((m) => {
    return `${m.readingDate} | ${m.meterType} (${m.meterNumber || '-'}): ${m.readingValue} ${m.unit}${m.notes ? ` | ${m.notes}` : ''}`;
  });

  const receiptSummary = params.receipts.slice(0, 20).map((r) => {
    const itemsText = r.items
      .slice(0, 15)
      .map((i) => `${i.name} (${i.totalPrice.toFixed(2)} ${r.currency})`)
      .join(', ');
    return `${r.receiptDate} | ${r.merchant} | ${r.totalAmount.toFixed(2)} ${r.currency}: ${itemsText}`;
  });

  const contextText = [
    'INVENTORY BOXES:',
    boxSummary.length > 0 ? boxSummary.join('\n') : '(none)',
    '',
    'APPLIANCES & WARRANTIES:',
    applianceSummary.length > 0 ? applianceSummary.join('\n') : '(none)',
    '',
    'UTILITY METER READINGS:',
    meterSummary.length > 0 ? meterSummary.join('\n') : '(none)',
    '',
    'RECENT RECEIPTS:',
    receiptSummary.length > 0 ? receiptSummary.join('\n') : '(none)',
    '',
    `QUESTION: ${cleanQuery}`,
  ].join('\n');

  const response = await routeGeminiRequest({
    module: 'inventory',
    model: 'gemini-3.5-flash-lite',
    locale: params.locale,
    systemInstruction,
    contents: [{ role: 'user', parts: [{ text: contextText }] }],
    generationConfig: {
      maxOutputTokens: 512,
    },
  });

  return response.text;
}

export function deriveFrequentReceiptSuggestions(
  receipts: SavedReceiptRecord[],
  limit = 8,
): FrequentSuggestion[] {
  const counts = new Map<
    string,
    { nameDe: string; namePl: string; count: number }
  >();

  for (const receipt of receipts) {
    for (const item of receipt.items) {
      if (item.category === 'deposit_discount') {
        continue;
      }
      const rawName = item.name.trim();
      if (rawName.length < 2) {
        continue;
      }
      const fromDict = resolvePairFromDictionary(rawName);
      const key = fromDict
        ? normalizeFold(fromDict.nameDe)
        : normalizeFold(rawName);
      if (!key) {
        continue;
      }

      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, {
          nameDe: fromDict ? fromDict.nameDe : rawName,
          namePl: fromDict ? fromDict.namePl : rawName,
          count: 1,
        });
      }
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([key, val]) => ({
      key,
      nameDe: val.nameDe,
      namePl: val.namePl,
      count: val.count,
    }));
}

export function buildShoppingListWhatsAppUrl(
  items: ShoppingItemRecord[],
  locale: Locale,
): string {
  const openItems = items.filter((item) => !item.checked);
  const header =
    locale === 'pl' ? 'Lista zakupów DomIQ:' : 'DomIQ Einkaufsliste:';

  const lines = openItems.map((item) => {
    const label =
      item.nameDe.toLowerCase() === item.namePl.toLowerCase()
        ? item.nameDe
        : `${item.nameDe} / ${item.namePl}`;
    return `• ${item.quantity} ${label}`;
  });

  const text = [header, ...lines].join('\n');
  const waBase = ['https:', '//', 'api', '.whatsapp.com/send?text='].join('');
  return waBase + encodeURIComponent(text);
}