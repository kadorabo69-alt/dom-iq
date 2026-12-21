import type { Locale } from '../../i18n/dictionaries';
import {
  parseJsonFromAi,
  routeGeminiRequest,
  type GeminiPart,
} from '../../lib/ai/geminiRouter';
import type { CompressedImageResult } from '../../lib/media/imageCompressor';
import { ensureAnonymousSession, supabase } from '../../lib/supabase/client';
import { createUuid, isUuid } from '../inventory/inventoryService';

export type MeterType = 'electricity' | 'gas' | 'water' | 'heating';

export const METER_UNITS: Record<MeterType, string> = {
  electricity: 'kWh',
  gas: 'm³',
  water: 'm³',
  heating: 'kWh',
};

export interface MeterReadingRecord {
  id: string;
  meterType: MeterType;
  meterNumber: string;
  readingValue: number;
  unit: string;
  readingDate: string;
  notes: string;
  createdAt: string;
  syncedToCloud: boolean;
}

export interface ExtractedMeterDraft {
  meterType: MeterType;
  meterNumber: string;
  readingValue: number | null;
  readingDate: string;
  notes: string;
}

export interface MeterAnalytics {
  sortedAsc: MeterReadingRecord[];
  sortedDesc: MeterReadingRecord[];
  latest: MeterReadingRecord | null;
  previous: MeterReadingRecord | null;
  deltaSincePrevious: number | null;
  projectedMonthly: number | null;
}

interface RawMeterAiPayload {
  meterType?: unknown;
  meterNumber?: unknown;
  readingValue?: unknown;
  notes?: unknown;
}

interface SupabaseMeterRow {
  id: string;
  household_id: string;
  created_by: string;
  meter_type: string;
  meter_number: string;
  reading_value: number;
  unit: string;
  reading_date: string;
  notes: string;
  created_at: string;
}

const METERS_CACHE_KEY = 'domiq:meters:cache';
const MAX_CACHED_METERS = 200;

const VALID_METER_TYPES = new Set<MeterType>([
  'electricity',
  'gas',
  'water',
  'heating',
]);

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeMeterType(
  value: unknown,
  fallback: MeterType = 'electricity',
): MeterType {
  const candidate = asTrimmedString(value) as MeterType;
  return VALID_METER_TYPES.has(candidate) ? candidate : fallback;
}

function normalizeDateString(value: unknown): string {
  const str = asTrimmedString(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(str)
    ? str
    : new Date().toISOString().slice(0, 10);
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

function parseReadingNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return roundTo(value, 3);
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(',', '.').replace(/[^0-9.]/g, '');
    if (!cleaned) {
      return null;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return roundTo(parsed, 3);
    }
  }
  return null;
}

export async function scanMeterPhoto(params: {
  locale: Locale;
  images?: ReadonlyArray<CompressedImageResult>;
  image?: CompressedImageResult;
  preferredType: MeterType;
}): Promise<ExtractedMeterDraft> {
  const photoList: Array<CompressedImageResult> =
    params.images && params.images.length > 0
      ? [...params.images]
      : params.image
        ? [params.image]
        : [];

  if (photoList.length === 0) {
    throw new Error('At least one photo is required for meter OCR');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';

  const systemInstruction = [
    'You are DomIQ High-Precision Utility Meter OCR, specialized in analog mechanical roller meters (Ferraris / Rollenzähler / Licznik mechaniczny) and digital smart meters.',
    'FORENSIC ROLLER & SMART METER INSPECTION PROTOCOL:',
    '- MECHANICAL DIGIT DRUMS / ROLLERS: Check carefully for half-rolled transition digits. If a drum is mid-transition between two digits (e.g. between 4 and 5), read the LOWER completed value unless the next digit to the right has already passed 0 (rolled over from 9 to 0).',
    '- DECIMAL SEPARATORS: Strictly identify red frames/borders, printed commas/dots, or silver-vs-red background digits — red/framed digits are fractional decimals (tenths/hundredths/thousandths), NOT whole integer m³ or kWh digits!',
    '- GLARE & GLASS COVERS: Look around light reflections, shadows, and scratches on protective glass covers. Never confuse specular glare with a decimal point or digit segment.',
    '- DIGITAL SMART METERS & OBIS CODES: Distinguish OBIS register codes carefully — read the main cumulative import register (1.8.0 total, or 1.8.1 tariff 1) and note if 2.8.0 (export/feed-in) is shown instead. Ignore small secondary status icons, error indicators, or instantaneous Watt readouts.',
    '- SERIAL NUMBER OCR: Double-check every character of the printed meter serial/ID number (distinguishing 0 vs O, 1 vs I, 5 vs S, 8 vs B, 2 vs Z).',
    '- Cross-reference multiple attached photos if provided (e.g. close-up of rollers + wider view of meter nameplate).',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):',
    '{',
    '  "meterType": "electricity" | "gas" | "water" | "heating",',
    '  "meterNumber": string,',
    '  "readingValue": number | null,',
    '  "notes": string',
    '}',
    'Rules:',
    `- Use "${params.preferredType}" as meterType unless clearly another meter type (kWh = electricity/heating, m³ = gas/water).`,
    '- Extract the meter serial/ID number into meterNumber if printed on the faceplate, otherwise "".',
    `- Write a concise observation (e.g. "Register 1.8.0", "Register 2.8.0", "Tarif T1", or uncertainty due to glare/half-rolled digit) in ${languageLabel}, or "" if none.`,
  ].join('\n');

  const prompt =
    params.locale === 'pl'
      ? `Odczytaj dokładny stan licznika (z uwzględnieniem czerwonych cyfr dziesiętnych i kodów OBIS) oraz numer seryjny ze wszystkich załączonych zdjęć (${photoList.length}).`
      : `Lies den exakten Zählerstand (inkl. roter Nachkommastellen, Übergangsrollen und OBIS-Codes) sowie die Zählernummer aus allen angehängten Fotos (${photoList.length}) aus.`;

  const parts: GeminiPart[] = photoList.map((photo) => ({
    inlineData: {
      mimeType: photo.mimeType,
      data: photo.base64Data,
    },
  }));
  parts.push({ text: prompt });

  const response = await routeGeminiRequest({
    module: 'inventory',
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
      maxOutputTokens: 2048,
    },
  });

  const raw = parseJsonFromAi<RawMeterAiPayload>(response.text);
  return {
    meterType: normalizeMeterType(raw.meterType, params.preferredType),
    meterNumber: asTrimmedString(raw.meterNumber),
    readingValue: parseReadingNumber(raw.readingValue),
    readingDate: new Date().toISOString().slice(0, 10),
    notes: asTrimmedString(raw.notes),
  };
}

function sortDesc(records: MeterReadingRecord[]): MeterReadingRecord[] {
  return [...records].sort((a, b) => {
    const dateCmp = b.readingDate.localeCompare(a.readingDate);
    return dateCmp !== 0 ? dateCmp : b.createdAt.localeCompare(a.createdAt);
  });
}

function readMetersCache(): MeterReadingRecord[] {
  try {
    const raw = window.localStorage.getItem(METERS_CACHE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    const records: MeterReadingRecord[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const id = asTrimmedString(rec.id);
      const readingValue = parseReadingNumber(rec.readingValue);
      if (!id || readingValue === null) {
        continue;
      }
      const meterType = normalizeMeterType(rec.meterType);
      records.push({
        id,
        meterType,
        meterNumber: asTrimmedString(rec.meterNumber),
        readingValue,
        unit: asTrimmedString(rec.unit) || METER_UNITS[meterType],
        readingDate: normalizeDateString(rec.readingDate),
        notes: asTrimmedString(rec.notes),
        createdAt: asTrimmedString(rec.createdAt) || new Date().toISOString(),
        syncedToCloud: Boolean(rec.syncedToCloud),
      });
    }

    return sortDesc(records).slice(0, MAX_CACHED_METERS);
  } catch {
    return [];
  }
}

function writeMetersCache(records: MeterReadingRecord[]): void {
  try {
    const sorted = sortDesc(records).slice(0, MAX_CACHED_METERS);
    window.localStorage.setItem(METERS_CACHE_KEY, JSON.stringify(sorted));
  } catch {
    // Safari Private Mode oder Quota-Limit still ignorieren
  }
}

function mapSupabaseMeterRow(row: SupabaseMeterRow): MeterReadingRecord {
  const meterType = normalizeMeterType(row.meter_type);
  return {
    id: row.id,
    meterType,
    meterNumber: row.meter_number ?? '',
    readingValue: parseReadingNumber(row.reading_value) ?? 0,
    unit: row.unit || METER_UNITS[meterType],
    readingDate: normalizeDateString(row.reading_date),
    notes: row.notes ?? '',
    createdAt: row.created_at,
    syncedToCloud: true,
  };
}

export async function loadMeterReadings(
  householdId: string | null,
): Promise<MeterReadingRecord[]> {
  const localCache = readMetersCache();
  if (!householdId || navigator.onLine === false) {
    return localCache;
  }

  try {
    const session = await ensureAnonymousSession();

    const unsynced = localCache.filter((item) => !item.syncedToCloud);
    for (const pending of unsynced) {
      const validId = isUuid(pending.id) ? pending.id : createUuid();
      await supabase.from('household_utility_meters').upsert(
        {
          id: validId,
          household_id: householdId,
          created_by: session.user.id,
          meter_type: pending.meterType,
          meter_number: pending.meterNumber,
          reading_value: pending.readingValue,
          unit: pending.unit,
          reading_date: pending.readingDate,
          notes: pending.notes,
          created_at: pending.createdAt,
        },
        { onConflict: 'id' },
      );
    }

    const { data, error } = await supabase
      .from('household_utility_meters')
      .select('*')
      .eq('household_id', householdId)
      .order('reading_date', { ascending: false })
      .order('created_at', { ascending: false });

    if (error || !Array.isArray(data)) {
      return localCache;
    }

    const cloudItems = (data as SupabaseMeterRow[]).map(mapSupabaseMeterRow);
    const cloudIds = new Set(cloudItems.map((c) => c.id));
    const remainingUnsynced = unsynced
      .filter((item) => !cloudIds.has(item.id))
      .map((item) => ({
        ...item,
        id: isUuid(item.id) ? item.id : createUuid(),
      }));

    const merged = sortDesc([...remainingUnsynced, ...cloudItems]);
    writeMetersCache(merged);
    return merged;
  } catch {
    return localCache;
  }
}

export async function addMeterReading(
  draft: {
    meterType: MeterType;
    meterNumber: string;
    readingValue: number;
    readingDate: string;
    notes: string;
  },
  householdId: string | null,
): Promise<MeterReadingRecord> {
  const now = new Date().toISOString();
  const meterType = normalizeMeterType(draft.meterType);
  const localRecord: MeterReadingRecord = {
    id: createUuid(),
    meterType,
    meterNumber: draft.meterNumber.trim(),
    readingValue: roundTo(draft.readingValue, 3),
    unit: METER_UNITS[meterType],
    readingDate: normalizeDateString(draft.readingDate),
    notes: draft.notes.trim(),
    createdAt: now,
    syncedToCloud: false,
  };

  const current = readMetersCache();
  writeMetersCache([localRecord, ...current]);

  if (!householdId || navigator.onLine === false) {
    return localRecord;
  }

  try {
    const session = await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_utility_meters')
      .upsert(
        {
          id: localRecord.id,
          household_id: householdId,
          created_by: session.user.id,
          meter_type: localRecord.meterType,
          meter_number: localRecord.meterNumber,
          reading_value: localRecord.readingValue,
          unit: localRecord.unit,
          reading_date: localRecord.readingDate,
          notes: localRecord.notes,
          created_at: localRecord.createdAt,
        },
        { onConflict: 'id' },
      )
      .select('*')
      .single();

    if (error || !data) {
      return localRecord;
    }

    const synced = mapSupabaseMeterRow(data as SupabaseMeterRow);
    const updated = readMetersCache().map((entry) =>
      entry.id === localRecord.id ? synced : entry,
    );
    writeMetersCache(updated);
    return synced;
  } catch {
    return localRecord;
  }
}

export async function deleteMeterReading(
  id: string,
  householdId: string | null,
): Promise<void> {
  const remaining = readMetersCache().filter((entry) => entry.id !== id);
  writeMetersCache(remaining);

  if (!householdId || navigator.onLine === false || !isUuid(id)) {
    return;
  }

  try {
    await ensureAnonymousSession();
    await supabase
      .from('household_utility_meters')
      .delete()
      .eq('id', id)
      .eq('household_id', householdId);
  } catch {
    // Offline-Löschung im lokalen Cache bereits vollzogen
  }
}

export function computeMeterAnalytics(
  readings: MeterReadingRecord[],
  meterType: MeterType,
): MeterAnalytics {
  const filtered = readings.filter((r) => r.meterType === meterType);
  const sortedAsc = [...filtered].sort((a, b) => {
    const dateCmp = a.readingDate.localeCompare(b.readingDate);
    return dateCmp !== 0 ? dateCmp : a.createdAt.localeCompare(b.createdAt);
  });
  const sortedDesc = [...sortedAsc].reverse();

  const latest = sortedDesc.at(0) ?? null;
  const previous = sortedDesc.at(1) ?? null;

  const deltaSincePrevious =
    latest && previous
      ? roundTo(latest.readingValue - previous.readingValue, 2)
      : null;

  let projectedMonthly: number | null = null;
  if (
    latest &&
    previous &&
    deltaSincePrevious !== null &&
    deltaSincePrevious >= 0 &&
    sortedAsc.length >= 2
  ) {
    const latestMs = Date.parse(`${latest.readingDate}T00:00:00Z`);
    const prevMs = Date.parse(`${previous.readingDate}T00:00:00Z`);
    const rawDays =
      Number.isFinite(latestMs) && Number.isFinite(prevMs)
        ? Math.round((latestMs - prevMs) / 86400000)
        : 1;
    const daysBetween = Math.max(1, rawDays);
    projectedMonthly = roundTo((deltaSincePrevious / daysBetween) * 30, 1);
  }

  return {
    sortedAsc,
    sortedDesc,
    latest,
    previous,
    deltaSincePrevious,
    projectedMonthly,
  };
}

export function checkReadingPlausibility(
  candidateValue: number,
  analytics: MeterAnalytics,
): 'ok' | 'lower' | 'spike' {
  if (!analytics.latest) {
    return 'ok';
  }
  if (candidateValue < analytics.latest.readingValue) {
    return 'lower';
  }
  if (
    analytics.projectedMonthly !== null &&
    analytics.projectedMonthly > 0 &&
    candidateValue - analytics.latest.readingValue > analytics.projectedMonthly * 4
  ) {
    return 'spike';
  }
  return 'ok';
}