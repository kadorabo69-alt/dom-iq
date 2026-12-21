import {
  AlertTriangle,
  Camera,
  Check,
  ChevronRight,
  Cloud,
  CloudOff,
  Droplets,
  Flame,
  Gauge,
  Home,
  ImagePlus,
  Languages,
  MapPin,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Share2,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Thermometer,
  Trash2,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import type { TranslationKey } from '../../i18n/dictionaries';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import { compressImageForAi } from '../../lib/media/imageCompressor';
import {
  computeWarrantyStatus,
  loadAppliances,
  type ApplianceRecord,
} from '../diagnostics/applianceService';
import {
  loadInventoryBoxes,
  type InventoryBoxRecord,
} from '../inventory/inventoryService';
import {
  fetchReceipts,
  type ReceiptCurrency,
  type SavedReceiptRecord,
} from '../receipts/receiptsService';
import {
  addShoppingItem,
  askHouseholdAssistant,
  buildShoppingListWhatsAppUrl,
  clearCheckedShoppingItems,
  deleteShoppingItem,
  deriveFrequentReceiptSuggestions,
  loadShoppingItems,
  needsBilingualTranslation,
  searchHouseholdInstant,
  toggleShoppingItem,
  translateMissingShoppingNames,
  type FrequentSuggestion,
  type ShoppingItemRecord,
} from './hubService';
import {
  METER_UNITS,
  addMeterReading,
  checkReadingPlausibility,
  computeMeterAnalytics,
  deleteMeterReading,
  loadMeterReadings,
  scanMeterPhoto,
  type MeterReadingRecord,
  type MeterType,
} from './meterService';

const METER_TYPES: readonly MeterType[] = [
  'electricity',
  'gas',
  'water',
  'heating',
] as const;

const METER_TYPE_KEYS: Record<MeterType, TranslationKey> = {
  electricity: 'meters.type.electricity',
  gas: 'meters.type.gas',
  water: 'meters.type.water',
  heating: 'meters.type.heating',
};

const METER_ICONS: Record<MeterType, LucideIcon> = {
  electricity: Zap,
  gas: Flame,
  water: Droplets,
  heating: Thermometer,
};

interface ChartPoint {
  x: number;
  y: number;
  id: string;
  date: string;
  value: number;
}

export default function HubModule() {
  const { locale, t } = useI18n();
  const { session, refreshStatus } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const activeSubTab =
    searchParams.get('tab') === 'meters' ? 'meters' : 'shopping';

  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const [boxes, setBoxes] = useState<InventoryBoxRecord[]>([]);
  const [receipts, setReceipts] = useState<SavedReceiptRecord[]>([]);
  const [appliances, setAppliances] = useState<ApplianceRecord[]>([]);
  const [shoppingItems, setShoppingItems] = useState<ShoppingItemRecord[]>([]);
  const [meterReadings, setMeterReadings] = useState<MeterReadingRecord[]>([]);
  const [isRefreshingShop, setIsRefreshingShop] = useState(false);

  // Ask / Search State
  const [askQuery, setAskQuery] = useState('');
  const [isAskingAi, setIsAskingAi] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [aiError, setAiError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  // Shopping Input & Translation State
  const [newItemName, setNewItemName] = useState('');
  const [newItemQty, setNewItemQty] = useState('');
  const [isAddingItem, setIsAddingItem] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);

  // Utility Meter Tracker State
  const meterCameraRef = useRef<HTMLInputElement | null>(null);
  const meterGalleryRef = useRef<HTMLInputElement | null>(null);

  const [selectedMeterType, setSelectedMeterType] =
    useState<MeterType>('electricity');
  const [meterFormOpen, setMeterFormOpen] = useState(false);
  const [formMeterType, setFormMeterType] = useState<MeterType>('electricity');
  const [formMeterNumber, setFormMeterNumber] = useState('');
  const [formMeterValue, setFormMeterValue] = useState('');
  const [formMeterDate, setFormMeterDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [formMeterNotes, setFormMeterNotes] = useState('');
  const [isScanningMeter, setIsScanningMeter] = useState(false);
  const [meterScanSuccess, setMeterScanSuccess] = useState(false);
  const [isSavingMeter, setIsSavingMeter] = useState(false);
  const [meterError, setMeterError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  const refreshAllData = useCallback(async () => {
    const [
      loadedBoxes,
      loadedReceipts,
      loadedAppliances,
      loadedShop,
      loadedMeters,
    ] = await Promise.all([
      loadInventoryBoxes(session.householdId),
      fetchReceipts(session.householdId),
      loadAppliances(session.householdId),
      loadShoppingItems(session.householdId),
      loadMeterReadings(session.householdId),
    ]);
    setBoxes(loadedBoxes);
    setReceipts(loadedReceipts);
    setAppliances(loadedAppliances);
    setShoppingItems(loadedShop);
    setMeterReadings(loadedMeters);
  }, [session.householdId]);

  useEffect(() => {
    let active = true;
    async function init() {
      const [
        loadedBoxes,
        loadedReceipts,
        loadedAppliances,
        loadedShop,
        loadedMeters,
      ] = await Promise.all([
        loadInventoryBoxes(session.householdId),
        fetchReceipts(session.householdId),
        loadAppliances(session.householdId),
        loadShoppingItems(session.householdId),
        loadMeterReadings(session.householdId),
      ]);
      if (active) {
        setBoxes(loadedBoxes);
        setReceipts(loadedReceipts);
        setAppliances(loadedAppliances);
        setShoppingItems(loadedShop);
        setMeterReadings(loadedMeters);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [session.householdId]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      void refreshAllData();
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshAllData]);

  const switchSubTab = (tab: 'shopping' | 'meters') => {
    triggerHaptic('light');
    if (tab === 'meters') {
      setSearchParams({ tab: 'meters' });
    } else {
      setSearchParams({});
    }
  };

  const instantResult = useMemo(
    () =>
      searchHouseholdInstant(
        askQuery,
        boxes,
        receipts,
        appliances,
        meterReadings,
      ),
    [askQuery, boxes, receipts, appliances, meterReadings],
  );

  const openItems = useMemo(
    () => shoppingItems.filter((item) => !item.checked),
    [shoppingItems],
  );

  const doneItems = useMemo(
    () => shoppingItems.filter((item) => item.checked),
    [shoppingItems],
  );

  const hasUntranslatedItems = useMemo(
    () => shoppingItems.some(needsBilingualTranslation),
    [shoppingItems],
  );

  const frequentSuggestions = useMemo(() => {
    const activeNames = new Set(
      openItems.flatMap((i) => [
        i.nameDe.trim().toLowerCase(),
        i.namePl.trim().toLowerCase(),
      ]),
    );
    return deriveFrequentReceiptSuggestions(receipts, 8).filter(
      (s) =>
        !activeNames.has(s.nameDe.toLowerCase()) &&
        !activeNames.has(s.namePl.toLowerCase()),
    );
  }, [receipts, openItems]);

  const meterAnalytics = useMemo(
    () => computeMeterAnalytics(meterReadings, selectedMeterType),
    [meterReadings, selectedMeterType],
  );

  const formMeterAnalytics = useMemo(
    () => computeMeterAnalytics(meterReadings, formMeterType),
    [meterReadings, formMeterType],
  );

  const parsedFormValue = useMemo(() => {
    const cleaned = formMeterValue.replace(',', '.').trim();
    if (!cleaned) {
      return null;
    }
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }, [formMeterValue]);

  const plausibilityStatus = useMemo(() => {
    if (parsedFormValue === null) {
      return 'ok' as const;
    }
    return checkReadingPlausibility(parsedFormValue, formMeterAnalytics);
  }, [parsedFormValue, formMeterAnalytics]);

  const chartGeometry = useMemo(() => {
    const pts = meterAnalytics.sortedAsc;
    if (pts.length < 2) {
      return null;
    }

    const width = 320;
    const height = 104;
    const padX = 14;
    const padY = 14;

    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (const p of pts) {
      if (p.readingValue < minVal) minVal = p.readingValue;
      if (p.readingValue > maxVal) maxVal = p.readingValue;
    }

    const span = maxVal - minVal;
    const plotW = width - padX * 2;
    const plotH = height - padY * 2;

    const svgPoints: ChartPoint[] = pts.map((p, idx) => {
      const x =
        pts.length > 1
          ? padX + (idx / (pts.length - 1)) * plotW
          : width / 2;
      const ratio = span > 0 ? (p.readingValue - minVal) / span : 0.5;
      const y = padY + (1 - ratio) * plotH;
      return {
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        id: p.id,
        date: p.readingDate,
        value: p.readingValue,
      };
    });

    const linePath = svgPoints
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt.x},${pt.y}`)
      .join(' ');
    const firstPt = svgPoints.at(0);
    const lastPt = svgPoints.at(svgPoints.length - 1);
    const areaPath =
      firstPt && lastPt
        ? `${linePath} L${lastPt.x},${height - padY} L${firstPt.x},${height - padY} Z`
        : '';

    return {
      width,
      height,
      svgPoints,
      linePath,
      areaPath,
      firstDate: firstPt?.date ?? '',
      lastDate: lastPt?.date ?? '',
    };
  }, [meterAnalytics.sortedAsc]);

  const formatMoney = (amount: number, currency: ReceiptCurrency): string => {
    try {
      return new Intl.NumberFormat(locale === 'pl' ? 'pl-PL' : 'de-DE', {
        style: 'currency',
        currency,
      }).format(amount);
    } catch {
      const symbol = currency === 'PLN' ? 'zł' : '€';
      return `${amount.toFixed(2)} ${symbol}`;
    }
  };

  const mapAiError = (err: unknown): { message: string; isUnauth: boolean } => {
    if (err instanceof GeminiRouterError) {
      if (err.code === 'UNAUTHENTICATED') {
        return { message: t('hub.ask.errUnauth'), isUnauth: true };
      }
      if (err.code === 'DAILY_QUOTA_EXCEEDED') {
        return { message: t('hub.ask.errQuota'), isUnauth: false };
      }
    }
    return { message: t('hub.ask.errGeneric'), isUnauth: false };
  };

  const handleAskSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = askQuery.trim();
    if (!clean) {
      return;
    }

    triggerHaptic('light');
    setIsAskingAi(true);
    setAiError(null);
    setAiAnswer(null);

    try {
      const answer = await askHouseholdAssistant({
        query: clean,
        locale,
        boxes,
        receipts,
        appliances,
        meters: meterReadings,
      });
      setAiAnswer(answer);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setAiError(mapAiError(err));
    } finally {
      setIsAskingAi(false);
    }
  };

  const handleChipClick = (chipText: string) => {
    triggerHaptic('light');
    setAskQuery(chipText);
    setAiAnswer(null);
    setAiError(null);
  };

  const handleRefreshShopping = async () => {
    triggerHaptic('light');
    setIsRefreshingShop(true);
    try {
      const loaded = await loadShoppingItems(session.householdId);
      setShoppingItems(loaded);
    } finally {
      setIsRefreshingShop(false);
    }
  };

  const handleAddShoppingSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = newItemName.trim();
    if (!clean) {
      return;
    }

    triggerHaptic('light');
    setIsAddingItem(true);
    setTranslateError(null);
    try {
      const created = await addShoppingItem({
        rawName: clean,
        quantity: newItemQty,
        locale,
        householdId: session.householdId,
      });
      setShoppingItems((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
      setNewItemName('');
      setNewItemQty('');
      triggerHaptic('success');
    } finally {
      setIsAddingItem(false);
    }
  };

  const handleAddSuggestion = async (suggestion: FrequentSuggestion) => {
    triggerHaptic('light');
    const rawName =
      suggestion.nameDe.toLowerCase() === suggestion.namePl.toLowerCase()
        ? suggestion.nameDe
        : `${suggestion.nameDe} / ${suggestion.namePl}`;

    const created = await addShoppingItem({
      rawName,
      quantity: '1x',
      locale: 'de',
      householdId: session.householdId,
    });
    setShoppingItems((prev) => [created, ...prev.filter((i) => i.id !== created.id)]);
    triggerHaptic('success');
  };

  const handleToggleItem = async (item: ShoppingItemRecord) => {
    triggerHaptic('light');
    const optimistic: ShoppingItemRecord = {
      ...item,
      checked: !item.checked,
      updatedAt: new Date().toISOString(),
    };
    setShoppingItems((prev) =>
      prev.map((entry) => (entry.id === item.id ? optimistic : entry)),
    );
    const saved = await toggleShoppingItem(item, session.householdId);
    setShoppingItems((prev) =>
      prev.map((entry) => (entry.id === saved.id ? saved : entry)),
    );
  };

  const handleDeleteItem = async (id: string) => {
    triggerHaptic('medium');
    setShoppingItems((prev) => prev.filter((item) => item.id !== id));
    await deleteShoppingItem(id, session.householdId);
  };

  const handleClearDone = async () => {
    triggerHaptic('medium');
    const snapshot = doneItems;
    if (snapshot.length === 0) {
      return;
    }
    setShoppingItems((prev) => prev.filter((item) => !item.checked));
    await clearCheckedShoppingItems(snapshot, session.householdId);
  };

  const handleTranslateMissing = async () => {
    triggerHaptic('light');
    setIsTranslating(true);
    setTranslateError(null);
    try {
      const updated = await translateMissingShoppingNames({
        items: shoppingItems,
        locale,
        householdId: session.householdId,
      });
      setShoppingItems(updated);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setTranslateError(mapAiError(err).message);
    } finally {
      setIsTranslating(false);
    }
  };

  // Utility Meter Handlers
  const handleMeterPhotoScan = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setMeterError(null);
    setMeterScanSuccess(false);
    setIsScanningMeter(true);

    try {
      const compressed = await compressImageForAi(file, 1920, 0.9);
      const extracted = await scanMeterPhoto({
        locale,
        image: compressed,
        preferredType: formMeterType,
      });

      setFormMeterType(extracted.meterType);
      setSelectedMeterType(extracted.meterType);
      if (extracted.meterNumber) {
        setFormMeterNumber(extracted.meterNumber);
      }
      if (extracted.readingValue !== null) {
        setFormMeterValue(String(extracted.readingValue));
      }
      setFormMeterDate(extracted.readingDate);
      if (extracted.notes) {
        setFormMeterNotes(extracted.notes);
      }
      setMeterScanSuccess(true);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setMeterError(mapAiError(err));
    } finally {
      setIsScanningMeter(false);
    }
  };

  const handleSaveMeterSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (parsedFormValue === null) {
      return;
    }

    triggerHaptic('light');
    setIsSavingMeter(true);
    setMeterError(null);

    try {
      const saved = await addMeterReading(
        {
          meterType: formMeterType,
          meterNumber: formMeterNumber,
          readingValue: parsedFormValue,
          readingDate: formMeterDate,
          notes: formMeterNotes,
        },
        session.householdId,
      );

      setMeterReadings((prev) => [saved, ...prev.filter((m) => m.id !== saved.id)]);
      setSelectedMeterType(saved.meterType);
      setFormMeterValue('');
      setFormMeterNotes('');
      setMeterScanSuccess(false);
      setMeterFormOpen(false);
      triggerHaptic('success');
    } finally {
      setIsSavingMeter(false);
    }
  };

  const handleDeleteMeter = async (id: string) => {
    triggerHaptic('medium');
    setMeterReadings((prev) => prev.filter((item) => item.id !== id));
    await deleteMeterReading(id, session.householdId);
  };

  const askChips = [
    t('hub.ask.chipDrill'),
    t('hub.ask.chipCable'),
    t('hub.ask.chipBorrowed'),
    t('hub.ask.chipLastSpend'),
  ];

  const hasInstantHits =
    instantResult.boxHits.length > 0 ||
    instantResult.applianceHits.length > 0 ||
    instantResult.meterHits.length > 0 ||
    instantResult.receiptHits.length > 0;

  return (
    <section className="space-y-4">
      {/* 1. Smart Household Header & "Wo liegt eigentlich…?" Search Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          <Home className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('hub.badge')}</span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{t('hub.title')}</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {t('hub.subtitle')}
        </p>

        <form onSubmit={(e) => void handleAskSubmit(e)} className="mt-4 space-y-2.5">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              {t('hub.ask.title')}
            </span>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-400"
                aria-hidden="true"
              />
              <input
                type="text"
                value={askQuery}
                onChange={(e) => {
                  setAskQuery(e.target.value);
                  setAiError(null);
                }}
                placeholder={t('hub.ask.placeholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 py-2.5 pr-10 pl-10 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
              {askQuery.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setAskQuery('');
                    setAiAnswer(null);
                    setAiError(null);
                  }}
                  aria-label={t('hub.ask.clear')}
                  className="absolute top-1/2 right-2.5 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-xl text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </label>

          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            {askChips.map((chip) => (
              <button
                key={chip}
                type="button"
                onClick={() => handleChipClick(chip)}
                className="shrink-0 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                {chip}
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={isAskingAi || !askQuery.trim()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            <span>{isAskingAi ? t('hub.ask.aiThinking') : t('hub.ask.aiBtn')}</span>
          </button>
        </form>

        {aiError && (
          <div className="mt-3 space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{aiError.message}</span>
            </div>
            {aiError.isUnauth && (
              <button
                type="button"
                onClick={() => navigate('/vault')}
                className="inline-flex items-center rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
              >
                {t('diagnostics.errUnauthLink')}
              </button>
            )}
          </div>
        )}

        {aiAnswer && (
          <div className="mt-3 rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-3.5 text-xs leading-relaxed text-emerald-950 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-100">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>DomIQ</span>
            </div>
            <p>{aiAnswer}</p>
          </div>
        )}

        {/* Instant Local Search Results */}
        {askQuery.trim().length > 0 && (
          <div className="mt-3.5 space-y-2 border-t border-zinc-200/70 pt-3 dark:border-zinc-800">
            <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">
              {t('hub.ask.instantTitle')}
            </p>

            {!hasInstantHits ? (
              !aiAnswer && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {t('hub.ask.noLocalMatch')}
                </p>
              )
            ) : (
              <div className="space-y-2">
                {instantResult.boxHits.map(({ box, matchedItemLabels }) => {
                  const boxTitle = locale === 'pl' ? box.titlePl : box.titleDe;
                  const shelfLabel = (box.shelfLabel ?? '').trim();
                  return (
                    <button
                      key={box.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        navigate(`/inventory?box=${encodeURIComponent(box.boxCode)}`);
                      }}
                      className="flex w-full items-center justify-between gap-2.5 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                    >
                      {box.thumbDataUrl && (
                        <img
                          src={box.thumbDataUrl}
                          alt={boxTitle}
                          className="h-10 w-10 shrink-0 rounded-xl border border-zinc-200 object-cover dark:border-zinc-700"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!box.thumbDataUrl && (
                            <Package
                              className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                              aria-hidden="true"
                            />
                          )}
                          <span className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white dark:bg-zinc-100 dark:text-zinc-900">
                            {box.boxCode}
                          </span>
                          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {boxTitle}
                          </span>
                        </div>
                        {shelfLabel && (
                          <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <MapPin className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{shelfLabel}</span>
                          </p>
                        )}
                        {matchedItemLabels.length > 0 && (
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {matchedItemLabels.join(' · ')}
                          </p>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <span>{t('hub.ask.openBox')}</span>
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}

                {instantResult.applianceHits.map((appliance) => {
                  const deviceName =
                    locale === 'pl' ? appliance.namePl : appliance.nameDe;
                  const warranty = computeWarrantyStatus(
                    appliance.purchaseDate,
                    appliance.warrantyMonths,
                  );
                  const subtitle = [
                    appliance.brand,
                    appliance.modelNumber,
                    warranty.expiresOn
                      ? `${t('appliances.untilLabel')} ${warranty.expiresOn}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <button
                      key={appliance.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        navigate('/diagnostics?tab=appliances');
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <ShieldCheck
                            className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                            aria-hidden="true"
                          />
                          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {deviceName}
                          </span>
                        </div>
                        {subtitle && (
                          <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {subtitle}
                          </p>
                        )}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <span>{t('hub.ask.openAppliances')}</span>
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}

                {instantResult.meterHits.map((meter) => (
                  <button
                    key={meter.id}
                    type="button"
                    onClick={() => {
                      setSelectedMeterType(meter.meterType);
                      switchSubTab('meters');
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Gauge
                          className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {t(METER_TYPE_KEYS[meter.meterType])}: {meter.readingValue}{' '}
                          {meter.unit}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {[meter.readingDate, meter.meterNumber]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                      <span>{t('hub.ask.openMeters')}</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>
                ))}

                {instantResult.receiptHits.map(({ receipt, matchedItemNames }) => (
                  <button
                    key={receipt.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      navigate('/receipts');
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Receipt
                          className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {receipt.merchant} ({receipt.receiptDate})
                        </span>
                        <span className="shrink-0 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                          {formatMoney(receipt.totalAmount, receipt.currency)}
                        </span>
                      </div>
                      {matchedItemNames.length > 0 && (
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {matchedItemNames.join(', ')}
                        </p>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                      <span>{t('hub.ask.openReceipts')}</span>
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Sub-Tab Segmented Switcher: Einkaufsliste | Zählerstände */}
      <div className="grid grid-cols-2 gap-1 rounded-2xl border border-zinc-200/80 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-900">
        <button
          type="button"
          onClick={() => switchSubTab('shopping')}
          className={[
            'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition',
            activeSubTab === 'shopping'
              ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
          ].join(' ')}
        >
          <ShoppingCart className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          <span>{t('hub.tab.shopping')}</span>
        </button>

        <button
          type="button"
          onClick={() => switchSubTab('meters')}
          className={[
            'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition',
            activeSubTab === 'meters'
              ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
          ].join(' ')}
        >
          <Gauge className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
          <span>{t('hub.tab.meters')}</span>
        </button>
      </div>

      {activeSubTab === 'shopping' ? (
        /* 2. Shared Bilingual Shopping List Card */
        <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShoppingCart
                className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                aria-hidden="true"
              />
              <h2 className="text-base font-semibold tracking-tight">
                {t('hub.shop.title')}
              </h2>
            </div>

            <div className="flex items-center gap-1.5">
              {isOnline && session.householdId ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <Cloud className="h-3 w-3" aria-hidden="true" />
                  <span>{t('hub.shop.syncCloud')}</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200/80 px-2.5 py-1 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  <CloudOff className="h-3 w-3" aria-hidden="true" />
                  <span>{t('hub.shop.syncLocal')}</span>
                </span>
              )}

              <button
                type="button"
                onClick={() => void handleRefreshShopping()}
                disabled={isRefreshingShop}
                aria-label={t('hub.shop.refresh')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-700 transition active:scale-95 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${isRefreshingShop ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleAddShoppingSubmit(e)}
            className="mt-3.5 space-y-2"
          >
            <div className="flex gap-2">
              <input
                type="text"
                value={newItemName}
                onChange={(e) => setNewItemName(e.target.value)}
                placeholder={t('hub.shop.inputPlaceholder')}
                className="min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
              <input
                type="text"
                value={newItemQty}
                onChange={(e) => setNewItemQty(e.target.value)}
                placeholder={t('hub.shop.qtyPlaceholder')}
                className="w-20 shrink-0 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
            </div>

            <button
              type="submit"
              disabled={isAddingItem || !newItemName.trim()}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('hub.shop.addBtn')}</span>
            </button>
          </form>

          {frequentSuggestions.length > 0 && (
            <div className="mt-3.5 space-y-1.5">
              <p className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                {t('hub.shop.suggestionsTitle')}
              </p>
              <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
                {frequentSuggestions.map((s) => {
                  const label = locale === 'pl' ? s.namePl : s.nameDe;
                  return (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => void handleAddSuggestion(s)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                    >
                      <Plus
                        className="h-3 w-3 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {hasUntranslatedItems && (
            <div className="mt-3 space-y-2">
              <button
                type="button"
                onClick={() => void handleTranslateMissing()}
                disabled={isTranslating}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/80 px-3.5 py-2 text-xs font-semibold text-emerald-800 transition active:scale-[0.99] disabled:opacity-60 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200"
              >
                <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {isTranslating
                    ? t('hub.shop.translating')
                    : t('hub.shop.translateBtn')}
                </span>
              </button>

              {translateError && (
                <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
                  {translateError}
                </p>
              )}
            </div>
          )}

          {openItems.length === 0 && doneItems.length === 0 ? (
            <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
              {t('hub.shop.empty')}
            </p>
          ) : (
            <div className="mt-4 space-y-2">
              {openItems.map((item) => {
                const primary = locale === 'pl' ? item.namePl : item.nameDe;
                const secondary = locale === 'pl' ? item.nameDe : item.namePl;
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2.5 rounded-2xl border border-zinc-200/70 bg-zinc-50/80 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/40"
                  >
                    <button
                      type="button"
                      onClick={() => void handleToggleItem(item)}
                      className="flex min-w-0 flex-1 items-center gap-3 text-left"
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-900" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {primary}
                          </span>
                          <span className="shrink-0 rounded-md bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                            {item.quantity}
                          </span>
                        </div>
                        {secondary.toLowerCase() !== primary.toLowerCase() && (
                          <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                            {secondary}
                          </p>
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label={t('hub.shop.deleteItem')}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}

              {openItems.length > 0 && (
                <a
                  href={buildShoppingListWhatsAppUrl(shoppingItems, locale)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99]"
                >
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('hub.shop.shareWhatsapp')}</span>
                </a>
              )}
            </div>
          )}

          {doneItems.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-zinc-200/70 pt-3.5 dark:border-zinc-800">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                  {t('hub.shop.doneTitle')} ({doneItems.length})
                </span>
                <button
                  type="button"
                  onClick={() => void handleClearDone()}
                  className="text-xs font-semibold text-rose-600 transition active:opacity-70 dark:text-rose-400"
                >
                  {t('hub.shop.clearDone')}
                </button>
              </div>

              <div className="space-y-1.5">
                {doneItems.map((item) => {
                  const primary = locale === 'pl' ? item.namePl : item.nameDe;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-2xl bg-zinc-50/50 px-3 py-2 opacity-70 dark:bg-zinc-800/25"
                    >
                      <button
                        type="button"
                        onClick={() => void handleToggleItem(item)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white">
                          <Check className="h-3 w-3" aria-hidden="true" />
                        </span>
                        <span className="truncate text-xs font-medium text-zinc-700 line-through dark:text-zinc-300">
                          {primary} ({item.quantity})
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteItem(item.id)}
                        aria-label={t('hub.shop.deleteItem')}
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* 3. Utility Meter Camera Tracker */
        <div className="space-y-4">
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex items-center gap-2">
              <Gauge className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h2 className="text-base font-semibold tracking-tight">{t('meters.title')}</h2>
            </div>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              {t('meters.subtitle')}
            </p>

            {/* Meter Type Pills */}
            <div className="-mx-1 mt-3.5 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {METER_TYPES.map((type) => {
                const Icon = METER_ICONS[type];
                const isSelected = selectedMeterType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setSelectedMeterType(type);
                      setFormMeterType(type);
                    }}
                    className={[
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition',
                      isSelected
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                        : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
                    ].join(' ')}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t(METER_TYPE_KEYS[type])}</span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setMeterFormOpen((prev) => !prev);
                setFormMeterType(selectedMeterType);
                setMeterError(null);
              }}
              className="mt-3.5 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition active:scale-[0.99]"
            >
              {meterFormOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{meterFormOpen ? t('meters.closeForm') : t('meters.addBtn')}</span>
            </button>

            {meterFormOpen && (
              <div className="mt-4 space-y-3 border-t border-zinc-200/70 pt-4 dark:border-zinc-800">
                <input
                  ref={meterCameraRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => void handleMeterPhotoScan(e)}
                />
                <input
                  ref={meterGalleryRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => void handleMeterPhotoScan(e)}
                />

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => meterCameraRef.current?.click()}
                    disabled={isScanningMeter}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3 py-2.5 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    <Camera className="h-4 w-4" aria-hidden="true" />
                    <span>{t('meters.cameraBtn')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => meterGalleryRef.current?.click()}
                    disabled={isScanningMeter}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    <ImagePlus className="h-4 w-4" aria-hidden="true" />
                    <span>{t('meters.libraryBtn')}</span>
                  </button>
                </div>

                {isScanningMeter && (
                  <div className="flex items-center gap-2 rounded-2xl bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-4 w-4 animate-pulse" aria-hidden="true" />
                    <span>{t('meters.scanning')}</span>
                  </div>
                )}

                {meterScanSuccess && (
                  <div className="flex items-center gap-2 rounded-2xl bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    <Check className="h-4 w-4" aria-hidden="true" />
                    <span>{t('meters.scanSuccess')}</span>
                  </div>
                )}

                {meterError && (
                  <div className="space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{meterError.message}</span>
                    </div>
                    {meterError.isUnauth && (
                      <button
                        type="button"
                        onClick={() => navigate('/vault')}
                        className="inline-flex items-center rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
                      >
                        {t('diagnostics.errUnauthLink')}
                      </button>
                    )}
                  </div>
                )}

                <form onSubmit={(e) => void handleSaveMeterSubmit(e)} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        {t('meters.typeLabel')}
                      </span>
                      <select
                        value={formMeterType}
                        onChange={(e) => setFormMeterType(e.target.value as MeterType)}
                        className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                      >
                        {METER_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {t(METER_TYPE_KEYS[type])} ({METER_UNITS[type]})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        {t('meters.numberLabel')}
                      </span>
                      <input
                        type="text"
                        value={formMeterNumber}
                        onChange={(e) => setFormMeterNumber(e.target.value)}
                        placeholder={t('meters.numberPlaceholder')}
                        className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        {t('meters.valueLabel')} ({METER_UNITS[formMeterType]})
                      </span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        min={0}
                        required
                        value={formMeterValue}
                        onChange={(e) => setFormMeterValue(e.target.value)}
                        placeholder={t('meters.valuePlaceholder')}
                        className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                      />
                    </label>

                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                        {t('meters.dateLabel')}
                      </span>
                      <input
                        type="date"
                        required
                        value={formMeterDate}
                        onChange={(e) => setFormMeterDate(e.target.value)}
                        className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                      />
                    </label>
                  </div>

                  {plausibilityStatus !== 'ok' && (
                    <div className="flex items-start gap-2 rounded-2xl border border-amber-300/70 bg-amber-50 p-3 text-xs font-medium text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100">
                      <AlertTriangle
                        className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
                        aria-hidden="true"
                      />
                      <span>
                        {plausibilityStatus === 'lower'
                          ? `${t('meters.warnLower')} ${formMeterAnalytics.latest?.readingValue ?? ''} ${METER_UNITS[formMeterType]}`
                          : t('meters.warnSpike')}
                      </span>
                    </div>
                  )}

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('meters.notesLabel')}
                    </span>
                    <input
                      type="text"
                      value={formMeterNotes}
                      onChange={(e) => setFormMeterNotes(e.target.value)}
                      placeholder={t('meters.notesPlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <button
                    type="submit"
                    disabled={isSavingMeter || parsedFormValue === null}
                    className="w-full rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-50"
                  >
                    {isSavingMeter ? t('meters.saving') : t('meters.saveBtn')}
                  </button>
                </form>
              </div>
            )}
          </div>

          {/* Analytics & SVG Trend Chart Card */}
          {meterAnalytics.latest && (
            <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {t('meters.latestLabel')}
                  </p>
                  <p className="mt-1 text-sm font-bold text-zinc-950 dark:text-zinc-50">
                    {meterAnalytics.latest.readingValue} {meterAnalytics.latest.unit}
                  </p>
                </div>

                <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {t('meters.deltaLabel')}
                  </p>
                  <p className="mt-1 text-sm font-bold text-emerald-700 dark:text-emerald-300">
                    {meterAnalytics.deltaSincePrevious !== null
                      ? `${meterAnalytics.deltaSincePrevious >= 0 ? '+' : ''}${meterAnalytics.deltaSincePrevious} ${meterAnalytics.latest.unit}`
                      : '—'}
                  </p>
                </div>

                <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-800/60">
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {t('meters.avgMonthLabel')}
                  </p>
                  <p className="mt-1 text-sm font-bold text-sky-700 dark:text-sky-300">
                    {meterAnalytics.projectedMonthly !== null
                      ? `~${meterAnalytics.projectedMonthly} ${meterAnalytics.latest.unit}`
                      : '—'}
                  </p>
                </div>
              </div>

              {chartGeometry && (
                <div className="mt-4 space-y-1.5">
                  <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                    {t('meters.chartTitle')}
                  </p>
                  <div className="overflow-hidden rounded-2xl bg-zinc-50 p-2 dark:bg-zinc-950/60">
                    <svg
                      viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
                      className="h-28 w-full"
                      role="img"
                      aria-label={t('meters.chartTitle')}
                    >
                      <defs>
                        <linearGradient id="meterAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
                          <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
                        </linearGradient>
                      </defs>
                      {chartGeometry.areaPath && (
                        <path d={chartGeometry.areaPath} fill="url(#meterAreaGrad)" />
                      )}
                      <path
                        d={chartGeometry.linePath}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      {chartGeometry.svgPoints.map((pt) => (
                        <circle
                          key={pt.id}
                          cx={pt.x}
                          cy={pt.y}
                          r="3.5"
                          fill="#10b981"
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                      ))}
                    </svg>
                    <div className="flex justify-between px-2 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                      <span>{chartGeometry.firstDate}</span>
                      <span>{chartGeometry.lastDate}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Readings History Card */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            {meterAnalytics.sortedDesc.length === 0 ? (
              <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t('meters.empty')}
              </p>
            ) : (
              <div className="space-y-2">
                {meterAnalytics.sortedDesc.map((reading) => (
                  <div
                    key={reading.id}
                    className="flex items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/70 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/40"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                          {reading.readingValue} {reading.unit}
                        </span>
                        {reading.syncedToCloud ? (
                          <Cloud
                            className="h-3 w-3 shrink-0 text-emerald-500"
                            aria-hidden="true"
                          />
                        ) : (
                          <CloudOff
                            className="h-3 w-3 shrink-0 text-zinc-400"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                        {[reading.readingDate, reading.meterNumber, reading.notes]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleDeleteMeter(reading.id)}
                      aria-label={t('meters.deleteBtn')}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}