import type { Locale } from '../../i18n/dictionaries';
import {
  parseJsonFromAi,
  routeGeminiRequest,
  type GeminiPart,
} from '../../lib/ai/geminiRouter';
import type { CompressedImageResult } from '../../lib/media/imageCompressor';
import { ensureAnonymousSession, supabase } from '../../lib/supabase/client';
import { createUuid, isUuid } from '../inventory/inventoryService';

export type ApplianceRoomZone =
  | 'kitchen'
  | 'bathroom'
  | 'living'
  | 'workshop'
  | 'garden';

export type ApplianceCurrency = 'EUR' | 'PLN';

export type WarrantyHealth = 'active' | 'expiring' | 'expired' | 'unknown';

export interface ApplianceRecord {
  id: string;
  nameDe: string;
  namePl: string;
  brand: string;
  modelNumber: string;
  serialNumber: string;
  merchant: string;
  purchaseDate: string;
  warrantyMonths: number;
  purchasePrice: number | null;
  currency: ApplianceCurrency;
  roomZone: ApplianceRoomZone;
  notes: string;
  updatedAt: string;
  createdAt: string;
  syncedToCloud: boolean;
}

export interface WarrantyComputation {
  status: WarrantyHealth;
  expiresOn: string | null;
  daysRemaining: number | null;
}

export interface ExtractedApplianceDraft {
  nameDe: string;
  namePl: string;
  brand: string;
  modelNumber: string;
  serialNumber: string;
  merchant: string;
  purchaseDate: string;
  warrantyMonths: number;
  purchasePrice: number | null;
  currency: ApplianceCurrency;
  roomZone: ApplianceRoomZone;
  notes: string;
}

interface RawApplianceAiPayload {
  nameDe?: unknown;
  namePl?: unknown;
  brand?: unknown;
  modelNumber?: unknown;
  serialNumber?: unknown;
  merchant?: unknown;
  purchaseDate?: unknown;
  warrantyMonths?: unknown;
  purchasePrice?: unknown;
  currency?: unknown;
  roomZone?: unknown;
  notes?: unknown;
}

interface SupabaseApplianceRow {
  id: string;
  household_id: string;
  created_by: string;
  name_de: string;
  name_pl: string;
  brand: string;
  model_number: string;
  serial_number: string;
  merchant: string;
  purchase_date: string | null;
  warranty_months: number;
  purchase_price: number | null;
  currency: string;
  room_zone: string;
  notes: string;
  updated_at: string;
  created_at: string;
}

const APPLIANCES_CACHE_KEY = 'domiq:appliances:cache';
const MAX_CACHED_APPLIANCES = 100;

const VALID_ROOM_ZONES = new Set<ApplianceRoomZone>([
  'kitchen',
  'bathroom',
  'living',
  'workshop',
  'garden',
]);

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeDateString(value: unknown): string {
  const str = asTrimmedString(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(str) ? str : '';
}

function normalizeCurrency(value: unknown): ApplianceCurrency {
  const upper = asTrimmedString(value).toUpperCase();
  if (upper === 'PLN' || upper.includes('ZL') || upper.includes('ZŁ')) {
    return 'PLN';
  }
  return 'EUR';
}

function normalizeRoomZone(value: unknown): ApplianceRoomZone {
  const zone = asTrimmedString(value) as ApplianceRoomZone;
  return VALID_ROOM_ZONES.has(zone) ? zone : 'kitchen';
}

function normalizeWarrantyMonths(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.min(240, Math.round(value));
  }
  if (typeof value === 'string') {
    const parsed = Number(value.replace(/[^0-9]/g, ''));
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(240, Math.round(parsed));
    }
  }
  return 24;
}

function normalizeOptionalPrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }
  if (typeof value === 'string') {
    const normalized = value.replace(',', '.').replace(/[^0-9.]/g, '');
    if (!normalized) {
      return null;
    }
    const parsed = Number(normalized);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round((parsed + Number.EPSILON) * 100) / 100;
    }
  }
  return null;
}

export function computeWarrantyStatus(
  purchaseDate: string,
  warrantyMonths: number,
): WarrantyComputation {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate) || warrantyMonths <= 0) {
    return { status: 'unknown', expiresOn: null, daysRemaining: null };
  }

  const parts = purchaseDate.split('-');
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);

  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return { status: 'unknown', expiresOn: null, daysRemaining: null };
  }

  const expiryUtcMs = Date.UTC(year, month - 1 + warrantyMonths, day);
  if (!Number.isFinite(expiryUtcMs)) {
    return { status: 'unknown', expiresOn: null, daysRemaining: null };
  }

  const now = new Date();
  const todayUtcMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const daysRemaining = Math.ceil((expiryUtcMs - todayUtcMs) / 86400000);
  const expiresOn = new Date(expiryUtcMs).toISOString().slice(0, 10);

  if (daysRemaining < 0) {
    return { status: 'expired', expiresOn, daysRemaining };
  }
  if (daysRemaining <= 60) {
    return { status: 'expiring', expiresOn, daysRemaining };
  }
  return { status: 'active', expiresOn, daysRemaining };
}

export async function scanApplianceNameplateOrInvoice(params: {
  locale: Locale;
  images?: ReadonlyArray<CompressedImageResult>;
  image?: CompressedImageResult;
}): Promise<ExtractedApplianceDraft> {
  const photoList: Array<CompressedImageResult> =
    params.images && params.images.length > 0
      ? [...params.images]
      : params.image
        ? [params.image]
        : [];

  if (photoList.length === 0) {
    throw new Error('At least one photo is required for appliance scanning');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';

  const systemInstruction = [
    'You are DomIQ Appliance & Warranty Extractor, specialized in high-precision OCR of appliance rating plates / nameplates (Typenschild / Tabliczka znamionowa — Bosch/Siemens E-Nr & FD, Miele, Samsung, LG, Beko, Makita, Kärcher) AND purchase receipts/invoices.',
    'MULTI-PHOTO NAMEPLATE + INVOICE FUSION:',
    '- You may receive 1 to 3 photos for the same appliance (for example: Photo 1 = rating plate with Brand, E-Nr./Model, S/N, FD, wattage; Photo 2 = receipt/invoice with Merchant, Purchase Date, Purchase Price, Currency, Warranty duration; Photo 3 = warranty certificate or close-up).',
    '- Fuse complementary details from ALL attached photos into ONE unified JSON object without discarding technical specs from the nameplate or purchase data from the receipt.',
    'STRICT CHARACTER-BY-CHARACTER OCR VERIFICATION:',
    '- Double-check EVERY character in "modelNumber" and "serialNumber" visually.',
    '- Carefully distinguish look-alike characters: 0 vs O, 1 vs I, 5 vs S, 8 vs B, and 2 vs Z.',
    '- Preserve Bosch/Siemens E-Nr. suffixes such as "/01", "/02", "/08" and capture FD manufacturing codes (e.g. "FD 0204") inside "notes" or "serialNumber" when present.',
    'Generate BOTH German (nameDe) and Polish (namePl) device names simultaneously (e.g. "Geschirrspüler" / "Zmywarka", "Akku-Bohrschrauber" / "Wkrętarka akumulatorowa").',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):',
    '{',
    '  "nameDe": string,',
    '  "namePl": string,',
    '  "brand": string,',
    '  "modelNumber": string,',
    '  "serialNumber": string,',
    '  "merchant": string,',
    '  "purchaseDate": string,',
    '  "warrantyMonths": number,',
    '  "purchasePrice": number | null,',
    '  "currency": "EUR" | "PLN",',
    '  "roomZone": "kitchen" | "bathroom" | "living" | "workshop" | "garden",',
    '  "notes": string',
    '}',
    'Rules:',
    '- Use "YYYY-MM-DD" for purchaseDate if visible on an invoice/receipt, otherwise "".',
    '- Default warrantyMonths to 24 unless an extended warranty duration is explicitly printed on any photo.',
    '- Set purchasePrice to null if no price is visible.',
    `- Write short technical notes (e.g. "2200W", "18V Li-Ion", "FD 0204", extended warranty terms) in ${languageLabel} or "" if none.`,
  ].join('\n');

  const prompt =
    params.locale === 'pl'
      ? `Przeanalizuj wszystkie załączone zdjęcia (${photoList.length}) i połącz dane z tabliczki znamionowej oraz paragonu/faktury w jeden dokładny obiekt JSON (weryfikacja znak po znaku).`
      : `Analysiere alle angehängten Fotos (${photoList.length}) und führe Typenschild- sowie Kaufbeleg-/Garantiedaten zeichengenau zu einem einheitlichen JSON-Objekt zusammen.`;

  const parts: GeminiPart[] = photoList.map((photo) => ({
    inlineData: {
      mimeType: photo.mimeType,
      data: photo.base64Data,
    },
  }));
  parts.push({ text: prompt });

  const response = await routeGeminiRequest({
    module: 'diagnostics',
    locale: params.locale,
    systemInstruction,
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 4096,
    },
  });

  const raw = parseJsonFromAi<RawApplianceAiPayload>(response.text);
  const nameDe = asTrimmedString(raw.nameDe);
  const namePl = asTrimmedString(raw.namePl);
  const brand = asTrimmedString(raw.brand);
  const modelNumber = asTrimmedString(raw.modelNumber);

  const fallbackDe =
    [brand, modelNumber].filter(Boolean).join(' ') || 'Haushaltsgerät';
  const fallbackPl =
    [brand, modelNumber].filter(Boolean).join(' ') || 'Urządzenie domowe';

  return {
    nameDe: nameDe || fallbackDe,
    namePl: namePl || fallbackPl,
    brand,
    modelNumber,
    serialNumber: asTrimmedString(raw.serialNumber),
    merchant: asTrimmedString(raw.merchant),
    purchaseDate: normalizeDateString(raw.purchaseDate),
    warrantyMonths: normalizeWarrantyMonths(raw.warrantyMonths),
    purchasePrice: normalizeOptionalPrice(raw.purchasePrice),
    currency: normalizeCurrency(raw.currency),
    roomZone: normalizeRoomZone(raw.roomZone),
    notes: asTrimmedString(raw.notes),
  };
}

function sortAppliances(items: ApplianceRecord[]): ApplianceRecord[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function readAppliancesCache(): ApplianceRecord[] {
  try {
    const raw = window.localStorage.getItem(APPLIANCES_CACHE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    const records: ApplianceRecord[] = [];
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
        brand: asTrimmedString(rec.brand),
        modelNumber: asTrimmedString(rec.modelNumber),
        serialNumber: asTrimmedString(rec.serialNumber),
        merchant: asTrimmedString(rec.merchant),
        purchaseDate: normalizeDateString(rec.purchaseDate),
        warrantyMonths: normalizeWarrantyMonths(rec.warrantyMonths),
        purchasePrice: normalizeOptionalPrice(rec.purchasePrice),
        currency: normalizeCurrency(rec.currency),
        roomZone: normalizeRoomZone(rec.roomZone),
        notes: asTrimmedString(rec.notes),
        updatedAt: asTrimmedString(rec.updatedAt) || new Date().toISOString(),
        createdAt: asTrimmedString(rec.createdAt) || new Date().toISOString(),
        syncedToCloud: Boolean(rec.syncedToCloud),
      });
    }

    return sortAppliances(records).slice(0, MAX_CACHED_APPLIANCES);
  } catch {
    return [];
  }
}

function writeAppliancesCache(items: ApplianceRecord[]): void {
  try {
    const sorted = sortAppliances(items).slice(0, MAX_CACHED_APPLIANCES);
    window.localStorage.setItem(APPLIANCES_CACHE_KEY, JSON.stringify(sorted));
  } catch {
    // Safari Private Mode oder Quota-Limit still ignorieren
  }
}

function mapSupabaseApplianceRow(row: SupabaseApplianceRow): ApplianceRecord {
  return {
    id: row.id,
    nameDe: row.name_de,
    namePl: row.name_pl,
    brand: row.brand ?? '',
    modelNumber: row.model_number ?? '',
    serialNumber: row.serial_number ?? '',
    merchant: row.merchant ?? '',
    purchaseDate: normalizeDateString(row.purchase_date),
    warrantyMonths: normalizeWarrantyMonths(row.warranty_months),
    purchasePrice: normalizeOptionalPrice(row.purchase_price),
    currency: normalizeCurrency(row.currency),
    roomZone: normalizeRoomZone(row.room_zone),
    notes: row.notes ?? '',
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    syncedToCloud: true,
  };
}

export async function loadAppliances(
  householdId: string | null,
): Promise<ApplianceRecord[]> {
  const localCache = readAppliancesCache();
  if (!householdId || navigator.onLine === false) {
    return localCache;
  }

  try {
    const session = await ensureAnonymousSession();

    const unsynced = localCache.filter((item) => !item.syncedToCloud);
    for (const pending of unsynced) {
      const validId = isUuid(pending.id) ? pending.id : createUuid();
      await supabase.from('household_appliances').upsert(
        {
          id: validId,
          household_id: householdId,
          created_by: session.user.id,
          name_de: pending.nameDe,
          name_pl: pending.namePl,
          brand: pending.brand,
          model_number: pending.modelNumber,
          serial_number: pending.serialNumber,
          merchant: pending.merchant,
          purchase_date: pending.purchaseDate || null,
          warranty_months: pending.warrantyMonths,
          purchase_price: pending.purchasePrice,
          currency: pending.currency,
          room_zone: pending.roomZone,
          notes: pending.notes,
          updated_at: pending.updatedAt,
          created_at: pending.createdAt,
        },
        { onConflict: 'id' },
      );
    }

    const { data, error } = await supabase
      .from('household_appliances')
      .select('*')
      .eq('household_id', householdId)
      .order('updated_at', { ascending: false });

    if (error || !Array.isArray(data)) {
      return localCache;
    }

    const cloudItems = (data as SupabaseApplianceRow[]).map(
      mapSupabaseApplianceRow,
    );
    const cloudIds = new Set(cloudItems.map((c) => c.id));
    const remainingUnsynced = unsynced
      .filter((item) => !cloudIds.has(item.id))
      .map((item) => ({
        ...item,
        id: isUuid(item.id) ? item.id : createUuid(),
      }));

    const merged = sortAppliances([...remainingUnsynced, ...cloudItems]);
    writeAppliancesCache(merged);
    return merged;
  } catch {
    return localCache;
  }
}

export async function saveAppliance(
  draft: ExtractedApplianceDraft & { id?: string; createdAt?: string },
  householdId: string | null,
): Promise<ApplianceRecord> {
  const now = new Date().toISOString();
  const validId = draft.id && isUuid(draft.id) ? draft.id : createUuid();
  const nameDe = draft.nameDe.trim() || draft.namePl.trim() || 'Gerät';
  const namePl = draft.namePl.trim() || draft.nameDe.trim() || 'Urządzenie';

  const localRecord: ApplianceRecord = {
    id: validId,
    nameDe,
    namePl,
    brand: draft.brand.trim(),
    modelNumber: draft.modelNumber.trim(),
    serialNumber: draft.serialNumber.trim(),
    merchant: draft.merchant.trim(),
    purchaseDate: normalizeDateString(draft.purchaseDate),
    warrantyMonths: normalizeWarrantyMonths(draft.warrantyMonths),
    purchasePrice: normalizeOptionalPrice(draft.purchasePrice),
    currency: normalizeCurrency(draft.currency),
    roomZone: normalizeRoomZone(draft.roomZone),
    notes: draft.notes.trim(),
    createdAt: draft.createdAt || now,
    updatedAt: now,
    syncedToCloud: false,
  };

  const existing = readAppliancesCache().filter((item) => item.id !== localRecord.id);
  writeAppliancesCache([localRecord, ...existing]);

  if (!householdId || navigator.onLine === false) {
    return localRecord;
  }

  try {
    const session = await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_appliances')
      .upsert(
        {
          id: localRecord.id,
          household_id: householdId,
          created_by: session.user.id,
          name_de: localRecord.nameDe,
          name_pl: localRecord.namePl,
          brand: localRecord.brand,
          model_number: localRecord.modelNumber,
          serial_number: localRecord.serialNumber,
          merchant: localRecord.merchant,
          purchase_date: localRecord.purchaseDate || null,
          warranty_months: localRecord.warrantyMonths,
          purchase_price: localRecord.purchasePrice,
          currency: localRecord.currency,
          room_zone: localRecord.roomZone,
          notes: localRecord.notes,
          updated_at: localRecord.updatedAt,
          created_at: localRecord.createdAt,
        },
        { onConflict: 'id' },
      )
      .select('*')
      .single();

    if (error || !data) {
      return localRecord;
    }

    const synced = mapSupabaseApplianceRow(data as SupabaseApplianceRow);
    const updatedCache = readAppliancesCache().map((entry) =>
      entry.id === synced.id ? synced : entry,
    );
    writeAppliancesCache(updatedCache);
    return synced;
  } catch {
    return localRecord;
  }
}

export async function deleteAppliance(
  id: string,
  householdId: string | null,
): Promise<void> {
  const remaining = readAppliancesCache().filter((entry) => entry.id !== id);
  writeAppliancesCache(remaining);

  if (!householdId || navigator.onLine === false || !isUuid(id)) {
    return;
  }

  try {
    await ensureAnonymousSession();
    await supabase
      .from('household_appliances')
      .delete()
      .eq('id', id)
      .eq('household_id', householdId);
  } catch {
    // Offline-Löschung im lokalen Cache bereits vollzogen
  }
}