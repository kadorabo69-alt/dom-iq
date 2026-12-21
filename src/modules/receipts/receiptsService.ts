import type { Locale } from '../../i18n/dictionaries';
import {
  parseJsonFromAi,
  routeGeminiRequest,
  type GeminiPart,
} from '../../lib/ai/geminiRouter';
import type { CompressedImageResult } from '../../lib/media/imageCompressor';
import { ensureAnonymousSession, supabase } from '../../lib/supabase/client';

export type ReceiptCurrency = 'EUR' | 'PLN';

export type ReceiptCategory =
  | 'groceries'
  | 'drugstore'
  | 'diy_home'
  | 'household'
  | 'pets'
  | 'leisure'
  | 'deposit_discount'
  | 'other';

export interface ReceiptLineItem {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  category: ReceiptCategory;
}

export interface ParsedReceipt {
  merchant: string;
  receiptDate: string;
  currency: ReceiptCurrency;
  totalAmount: number;
  items: ReceiptLineItem[];
  categoryTotals: Partial<Record<ReceiptCategory, number>>;
}

export interface SavedReceiptRecord extends ParsedReceipt {
  id: string;
  createdAt: string;
  syncedToCloud: boolean;
}

const CACHE_STORAGE_KEY = 'domiq:receipts:cache';
const MAX_CACHED_RECEIPTS = 50;

const VALID_CATEGORIES = new Set<ReceiptCategory>([
  'groceries',
  'drugstore',
  'diy_home',
  'household',
  'pets',
  'leisure',
  'deposit_discount',
  'other',
]);

interface RawReceiptPayload {
  merchant?: unknown;
  receiptDate?: unknown;
  currency?: unknown;
  totalAmount?: unknown;
  items?: unknown;
}

interface SupabaseReceiptRow {
  id: string;
  household_id: string;
  created_by: string;
  merchant: string;
  receipt_date: string;
  currency: string;
  total_amount: number;
  items: unknown;
  category_totals: unknown;
  created_at: string;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function parseNumeric(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.replace(',', '.').replace(/[^0-9.-]/g, '');
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function createItemId(index: number): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `item-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

function createLocalReceiptId(): string {
  return `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function normalizeCurrency(raw: unknown): ReceiptCurrency {
  const upper = asTrimmedString(raw).toUpperCase();
  if (upper === 'PLN' || upper.includes('ZL') || upper.includes('ZŁ')) {
    return 'PLN';
  }
  return 'EUR';
}

function normalizeCategory(raw: unknown): ReceiptCategory {
  const str = asTrimmedString(raw) as ReceiptCategory;
  return VALID_CATEGORIES.has(str) ? str : 'other';
}

function normalizeDate(raw: unknown): string {
  const str = asTrimmedString(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }
  return new Date().toISOString().slice(0, 10);
}

function normalizeItems(rawItems: unknown): ReceiptLineItem[] {
  if (!Array.isArray(rawItems)) {
    return [];
  }

  const items: ReceiptLineItem[] = [];
  rawItems.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      return;
    }
    const rec = entry as Record<string, unknown>;
    const name = asTrimmedString(rec.name);
    if (!name) {
      return;
    }

    const rawQty = parseNumeric(rec.quantity, 1);
    const quantity = rawQty > 0 ? round2(rawQty) : 1;

    let totalPrice = round2(parseNumeric(rec.totalPrice, 0));
    let unitPrice = round2(parseNumeric(rec.unitPrice, 0));

    if (totalPrice === 0 && unitPrice !== 0) {
      totalPrice = round2(unitPrice * quantity);
    } else if (unitPrice === 0 && totalPrice !== 0) {
      unitPrice = round2(totalPrice / quantity);
    }

    const id = asTrimmedString(rec.id) || createItemId(index);
    const category = normalizeCategory(rec.category);

    items.push({
      id,
      name,
      quantity,
      unitPrice,
      totalPrice,
      category,
    });
  });

  return items;
}

export function recalculateReceiptTotals(items: ReceiptLineItem[]): {
  totalAmount: number;
  categoryTotals: Partial<Record<ReceiptCategory, number>>;
} {
  const categoryTotals: Partial<Record<ReceiptCategory, number>> = {};
  let sum = 0;

  for (const item of items) {
    const lineTotal = round2(item.totalPrice);
    sum += lineTotal;
    const prev = categoryTotals[item.category] ?? 0;
    categoryTotals[item.category] = round2(prev + lineTotal);
  }

  return {
    totalAmount: round2(sum),
    categoryTotals,
  };
}

function normalizeParsedReceipt(
  raw: RawReceiptPayload,
  locale: Locale,
): ParsedReceipt {
  const defaultMerchant = locale === 'pl' ? 'Paragon' : 'Kassenbon';
  const merchant = asTrimmedString(raw.merchant) || defaultMerchant;
  const receiptDate = normalizeDate(raw.receiptDate);
  const currency = normalizeCurrency(raw.currency);
  const items = normalizeItems(raw.items);

  if (items.length > 0) {
    const { totalAmount, categoryTotals } = recalculateReceiptTotals(items);
    return {
      merchant,
      receiptDate,
      currency,
      totalAmount,
      items,
      categoryTotals,
    };
  }

  const fallbackTotal = round2(parseNumeric(raw.totalAmount, 0));
  return {
    merchant,
    receiptDate,
    currency,
    totalAmount: fallbackTotal,
    items: [],
    categoryTotals: fallbackTotal !== 0 ? { other: fallbackTotal } : {},
  };
}

export async function scanReceiptImage(params: {
  locale: Locale;
  images?: ReadonlyArray<CompressedImageResult>;
  image?: CompressedImageResult;
  note?: string;
}): Promise<ParsedReceipt> {
  const photoList: Array<CompressedImageResult> =
    params.images && params.images.length > 0
      ? [...params.images]
      : params.image
        ? [params.image]
        : [];

  if (photoList.length === 0) {
    throw new Error('At least one receipt photo is required for scanning');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';

  const systemInstruction = [
    'You are DomIQ Forensic Receipt Scanner, specialized in German (EUR) retail/hardware receipts (Kassenbon) and Polish fiscal receipts (Paragon fiskalny, PLN).',
    `Format clean human-readable item names in ${languageLabel} while preserving recognizable brand or product names (expand cryptic POS abbreviations slightly for clarity).`,
    'MULTI-SECTION LONG RECEIPT STITCHING & DEDUPLICATION:',
    '- You may receive 1 to 3 overlapping HD photos of a single long supermarket or hardware store receipt in sequence (Photo 1 = top section with merchant/date and first items, Photo 2 = middle section with items, Photo 3 = bottom section with final items, discounts/Pfand/rabat, and SUMA PLN / SUMME EUR).',
    '- Stitch all sections chronologically from top to bottom into ONE unified receipt.',
    '- Cross-reference the overlapping border between the bottom of Photo 1 and top of Photo 2 (and bottom of Photo 2 and top of Photo 3). Strictly DEDUPLICATE overlapping line items so no product is ever counted twice!',
    '- Only keep identical products twice if they genuinely appear as two separate purchases within the continuous non-overlapping receipt text.',
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no explanation):',
    '{',
    '  "merchant": string,',
    '  "receiptDate": "YYYY-MM-DD",',
    '  "currency": "EUR" | "PLN",',
    '  "totalAmount": number,',
    '  "items": [',
    '    {',
    '      "name": string,',
    '      "quantity": number,',
    '      "unitPrice": number,',
    '      "totalPrice": number,',
    '      "category": "groceries" | "drugstore" | "diy_home" | "household" | "pets" | "leisure" | "deposit_discount" | "other"',
    '    }',
    '  ]',
    '}',
    'Parsing rules:',
    '- German receipts: look for SUMME / Gesamt / Bar / EC-Karte (EUR). Put Pfand (+0.25), Leergut/Pfandrückgabe (negative), and Aktionsrabatt/Aktionsabzug/Coupon (negative) in "deposit_discount".',
    '- Polish receipts (Paragon fiskalny): look for SUMA PLN and PTU/VAT letters A/B/C/D. Parse quantity multipliers such as "2 x 4,99", "0,650 x 12,99", or "3 szt * 2,50" accurately. Put discount lines (Rabat / Upust / Promocja) appearing directly below an item as negative entries, and Opakowanie zwrotne / Kaucja with the exact positive or negative sign, in "deposit_discount".',
    '- Keep negative signs on discounts and bottle returns so item totals sum accurately to the paid total printed on the receipt.',
    '- Verify printed digits carefully (0 vs 8, 3 vs 8, 5 vs 6, decimal commas vs dots).',
    '- Extract EVERY line item completely (do not truncate long receipts with 30–50 items). Round all currency numbers to 2 decimal places.',
  ].join('\n');

  const userNote = params.note?.trim();
  const sectionLabel = `${photoList.length} photo${photoList.length === 1 ? '' : 's'}`;
  const defaultPrompt =
    params.locale === 'pl'
      ? `Odczytaj wszystkie pozycje ze wszystkich załączonych zdjęć (${sectionLabel}), połącz zachodzące na siebie sekcje bez duplikatów i przypisz kategorie.`
      : `Lies alle Positionen aus allen angehängten Fotos (${sectionLabel}) aus, führe überlappende Abschnitte ohne Duplikate zusammen und ordne Kategorien zu.`;

  const prompt = userNote ? `[${sectionLabel}] ${userNote}` : defaultPrompt;

  const parts: GeminiPart[] = photoList.map((photo) => ({
    inlineData: {
      mimeType: photo.mimeType,
      data: photo.base64Data,
    },
  }));
  parts.push({ text: prompt });

  const response = await routeGeminiRequest({
    module: 'receipts',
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

  const rawParsed = parseJsonFromAi<RawReceiptPayload>(response.text);
  return normalizeParsedReceipt(rawParsed, params.locale);
}

function readReceiptCache(): SavedReceiptRecord[] {
  try {
    const raw = window.localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    const records: SavedReceiptRecord[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const id = asTrimmedString(rec.id);
      if (!id) {
        continue;
      }
      const items = normalizeItems(rec.items);
      const totals =
        items.length > 0
          ? recalculateReceiptTotals(items)
          : {
              totalAmount: round2(parseNumeric(rec.totalAmount, 0)),
              categoryTotals: {} as Partial<Record<ReceiptCategory, number>>,
            };

      records.push({
        id,
        createdAt: asTrimmedString(rec.createdAt) || new Date().toISOString(),
        syncedToCloud: Boolean(rec.syncedToCloud),
        merchant: asTrimmedString(rec.merchant) || 'Receipt',
        receiptDate: normalizeDate(rec.receiptDate),
        currency: normalizeCurrency(rec.currency),
        totalAmount: totals.totalAmount,
        items,
        categoryTotals: totals.categoryTotals,
      });
    }

    return records.slice(0, MAX_CACHED_RECEIPTS);
  } catch {
    return [];
  }
}

function writeReceiptCache(records: SavedReceiptRecord[]): void {
  try {
    const trimmed = records.slice(0, MAX_CACHED_RECEIPTS);
    window.localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Safari Private Mode oder Quota-Limit still ignorieren
  }
}

function mapSupabaseRow(row: SupabaseReceiptRow): SavedReceiptRecord {
  const items = normalizeItems(row.items);
  const recalculated =
    items.length > 0
      ? recalculateReceiptTotals(items)
      : {
          totalAmount: round2(parseNumeric(row.total_amount, 0)),
          categoryTotals: {} as Partial<Record<ReceiptCategory, number>>,
        };

  return {
    id: row.id,
    createdAt: row.created_at,
    syncedToCloud: true,
    merchant: row.merchant,
    receiptDate: normalizeDate(row.receipt_date),
    currency: normalizeCurrency(row.currency),
    totalAmount:
      items.length > 0 ? recalculated.totalAmount : round2(parseNumeric(row.total_amount, 0)),
    items,
    categoryTotals: recalculated.categoryTotals,
  };
}

export async function fetchReceipts(
  householdId: string | null,
): Promise<SavedReceiptRecord[]> {
  const localCache = readReceiptCache();
  if (!householdId) {
    return localCache;
  }

  try {
    await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_receipts')
      .select('*')
      .eq('household_id', householdId)
      .order('receipt_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(MAX_CACHED_RECEIPTS);

    if (error || !Array.isArray(data)) {
      return localCache;
    }

    const cloudRecords = (data as SupabaseReceiptRow[]).map(mapSupabaseRow);
    const localUnsynced = localCache.filter((entry) => !entry.syncedToCloud);
    const merged = [...localUnsynced, ...cloudRecords].slice(0, MAX_CACHED_RECEIPTS);

    writeReceiptCache(merged);
    return merged;
  } catch {
    return localCache;
  }
}

export async function saveReceipt(
  receipt: ParsedReceipt,
  householdId: string | null,
): Promise<SavedReceiptRecord> {
  const recalculated =
    receipt.items.length > 0
      ? recalculateReceiptTotals(receipt.items)
      : { totalAmount: round2(receipt.totalAmount), categoryTotals: receipt.categoryTotals };

  const localRecord: SavedReceiptRecord = {
    id: createLocalReceiptId(),
    createdAt: new Date().toISOString(),
    syncedToCloud: false,
    merchant: receipt.merchant.trim() || 'Receipt',
    receiptDate: normalizeDate(receipt.receiptDate),
    currency: receipt.currency,
    totalAmount: recalculated.totalAmount,
    items: receipt.items,
    categoryTotals: recalculated.categoryTotals,
  };

  const cacheBefore = readReceiptCache();
  writeReceiptCache([localRecord, ...cacheBefore]);

  if (!householdId) {
    return localRecord;
  }

  try {
    const session = await ensureAnonymousSession();
    const { data, error } = await supabase
      .from('household_receipts')
      .insert({
        household_id: householdId,
        created_by: session.user.id,
        merchant: localRecord.merchant,
        receipt_date: localRecord.receiptDate,
        currency: localRecord.currency,
        total_amount: localRecord.totalAmount,
        items: localRecord.items,
        category_totals: localRecord.categoryTotals,
      })
      .select('*')
      .single();

    if (error || !data) {
      return localRecord;
    }

    const syncedRecord = mapSupabaseRow(data as SupabaseReceiptRow);
    const updatedCache = readReceiptCache().filter((entry) => entry.id !== localRecord.id);
    writeReceiptCache([syncedRecord, ...updatedCache]);
    return syncedRecord;
  } catch {
    return localRecord;
  }
}

export async function deleteReceipt(
  id: string,
  householdId: string | null,
): Promise<void> {
  const nextCache = readReceiptCache().filter((entry) => entry.id !== id);
  writeReceiptCache(nextCache);

  if (!householdId || !isUuid(id)) {
    return;
  }

  try {
    await ensureAnonymousSession();
    await supabase
      .from('household_receipts')
      .delete()
      .eq('id', id)
      .eq('household_id', householdId);
  } catch {
    // Cloud-Löschfehler bei Offline-Betrieb still ignorieren
  }
}

function sanitizeTsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim();
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function buildExportRows(
  receipts: SavedReceiptRecord[],
  locale: Locale,
  categoryLabels: Record<ReceiptCategory, string>,
): { headers: [string, string, string, string, string, string, string]; rows: string[][] } {
  const headers: [string, string, string, string, string, string, string] =
    locale === 'pl'
      ? ['Data', 'Sklep', 'Produkt', 'Kategoria', 'Ilość', 'Kwota', 'Waluta']
      : ['Datum', 'Händler', 'Artikel', 'Kategorie', 'Menge', 'Betrag', 'Währung'];

  const rows: string[][] = [];

  for (const receipt of receipts) {
    if (receipt.items.length === 0) {
      rows.push([
        receipt.receiptDate,
        receipt.merchant,
        receipt.merchant,
        categoryLabels.other,
        '1',
        receipt.totalAmount.toFixed(2),
        receipt.currency,
      ]);
      continue;
    }

    for (const item of receipt.items) {
      rows.push([
        receipt.receiptDate,
        receipt.merchant,
        item.name,
        categoryLabels[item.category],
        String(item.quantity),
        item.totalPrice.toFixed(2),
        receipt.currency,
      ]);
    }
  }

  return { headers, rows };
}

export function formatReceiptsAsTsvForSheets(
  receipts: SavedReceiptRecord[],
  locale: Locale,
  categoryLabels: Record<ReceiptCategory, string>,
): string {
  const { headers, rows } = buildExportRows(receipts, locale, categoryLabels);
  const allRows = [headers, ...rows];
  return allRows.map((row) => row.map(sanitizeTsvCell).join('\t')).join('\n');
}

export function downloadReceiptsCsv(
  receipts: SavedReceiptRecord[],
  filenameSlug: string,
  locale: Locale,
  categoryLabels: Record<ReceiptCategory, string>,
): void {
  const { headers, rows } = buildExportRows(receipts, locale, categoryLabels);
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const safeSlug = filenameSlug.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'receipts';
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `domiq-${safeSlug}.csv`;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}