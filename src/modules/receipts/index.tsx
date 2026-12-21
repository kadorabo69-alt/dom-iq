import {
  AlertTriangle,
  Camera,
  Check,
  Cloud,
  Copy,
  Download,
  HardDrive,
  ImagePlus,
  Plus,
  Receipt,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import {
  compressFilesForAi,
  MAX_MULTI_PHOTOS,
  type CompressedImageResult,
} from '../../lib/media/imageCompressor';
import {
  deleteReceipt,
  downloadReceiptsCsv,
  fetchReceipts,
  formatReceiptsAsTsvForSheets,
  recalculateReceiptTotals,
  saveReceipt,
  scanReceiptImage,
  type ParsedReceipt,
  type ReceiptCategory,
  type ReceiptCurrency,
  type SavedReceiptRecord,
} from './receiptsService';

const ALL_CATEGORIES: readonly ReceiptCategory[] = [
  'groceries',
  'drugstore',
  'diy_home',
  'household',
  'pets',
  'leisure',
  'deposit_discount',
  'other',
] as const;

type ActiveReceiptView =
  | { kind: 'draft'; data: ParsedReceipt }
  | { kind: 'saved'; data: SavedReceiptRecord };

export default function ReceiptsModule() {
  const { locale, t } = useI18n();
  const { session, refreshStatus } = useAuth();
  const navigate = useNavigate();

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedImages, setSelectedImages] = useState<Array<CompressedImageResult>>([]);
  const [isCompressing, setIsCompressing] = useState(false);
  const [note, setNote] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  const [activeView, setActiveView] = useState<ActiveReceiptView | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [copiedSingle, setCopiedSingle] = useState(false);
  const [copiedAll, setCopiedAll] = useState(false);

  const [receipts, setReceipts] = useState<SavedReceiptRecord[]>([]);

  const categoryLabels = useMemo<Record<ReceiptCategory, string>>(
    () => ({
      groceries: t('receipts.cat.groceries'),
      drugstore: t('receipts.cat.drugstore'),
      diy_home: t('receipts.cat.diy_home'),
      household: t('receipts.cat.household'),
      pets: t('receipts.cat.pets'),
      leisure: t('receipts.cat.leisure'),
      deposit_discount: t('receipts.cat.deposit_discount'),
      other: t('receipts.cat.other'),
    }),
    [t],
  );

  useEffect(() => {
    let active = true;
    async function load() {
      const list = await fetchReceipts(session.householdId);
      if (active) {
        setReceipts(list);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [session.householdId]);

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

  const mapRouterError = (err: unknown): { message: string; isUnauth: boolean } => {
    if (err instanceof GeminiRouterError) {
      if (err.code === 'UNAUTHENTICATED') {
        return { message: t('receipts.errUnauth'), isUnauth: true };
      }
      if (err.code === 'DAILY_QUOTA_EXCEEDED') {
        return { message: t('receipts.errQuota'), isUnauth: false };
      }
      if (err.code === 'RATE_LIMITED') {
        return { message: t('receipts.errRate'), isUnauth: false };
      }
    }
    return { message: t('receipts.errGeneric'), isUnauth: false };
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    const remainingSlots = MAX_MULTI_PHOTOS - selectedImages.length;
    if (pickedFiles.length === 0 || remainingSlots <= 0) {
      return;
    }

    setScanError(null);
    setIsCompressing(true);
    try {
      const compressedList = await compressFilesForAi(
        pickedFiles,
        remainingSlots,
        1920,
        0.9,
      );
      if (compressedList.length > 0) {
        setSelectedImages((prev) =>
          [...prev, ...compressedList].slice(0, MAX_MULTI_PHOTOS),
        );
        triggerHaptic('light');
      }
    } catch {
      setScanError({ message: t('receipts.errImage'), isUnauth: false });
    } finally {
      setIsCompressing(false);
    }
  };

  const handleRemovePhotoAt = (index: number) => {
    triggerHaptic('light');
    setSelectedImages((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleNewScan = () => {
    triggerHaptic('light');
    setActiveView(null);
    setSelectedImages([]);
    setNote('');
    setScanError(null);
    setCopiedSingle(false);
  };

  const handleScanSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setScanError(null);

    if (selectedImages.length === 0) {
      setScanError({ message: t('receipts.errPhotoRequired'), isUnauth: false });
      return;
    }

    triggerHaptic('light');
    setIsScanning(true);

    try {
      const parsed = await scanReceiptImage({
        locale,
        images: selectedImages,
        note,
      });
      setActiveView({ kind: 'draft', data: parsed });
      setCopiedSingle(false);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setScanError(mapRouterError(err));
    } finally {
      setIsScanning(false);
    }
  };

  const updateActiveData = (updater: (prev: ParsedReceipt) => ParsedReceipt) => {
    setActiveView((prev) => {
      if (!prev) {
        return null;
      }
      if (prev.kind === 'draft') {
        return { kind: 'draft', data: updater(prev.data) };
      }
      const nextParsed = updater(prev.data);
      return {
        kind: 'saved',
        data: {
          ...prev.data,
          ...nextParsed,
        },
      };
    });
  };

  const handleRemoveLineItem = (itemId: string) => {
    triggerHaptic('light');
    updateActiveData((prev) => {
      const nextItems = prev.items.filter((item) => item.id !== itemId);
      const { totalAmount, categoryTotals } = recalculateReceiptTotals(nextItems);
      return {
        ...prev,
        items: nextItems,
        totalAmount,
        categoryTotals,
      };
    });
  };

  const handleChangeItemCategory = (itemId: string, nextCategory: ReceiptCategory) => {
    triggerHaptic('light');
    updateActiveData((prev) => {
      const nextItems = prev.items.map((item) =>
        item.id === itemId ? { ...item, category: nextCategory } : item,
      );
      const { totalAmount, categoryTotals } = recalculateReceiptTotals(nextItems);
      return {
        ...prev,
        items: nextItems,
        totalAmount,
        categoryTotals,
      };
    });
  };

  const handleSaveReceipt = async () => {
    if (!activeView || activeView.kind !== 'draft') {
      return;
    }

    triggerHaptic('light');
    setIsSaving(true);
    try {
      const saved = await saveReceipt(activeView.data, session.householdId);
      setReceipts((prev) => [saved, ...prev.filter((r) => r.id !== saved.id)]);
      setActiveView({ kind: 'saved', data: saved });
      triggerHaptic('success');
    } finally {
      setIsSaving(false);
    }
  };

  const toExportableRecord = (view: ActiveReceiptView): SavedReceiptRecord => {
    if (view.kind === 'saved') {
      return view.data;
    }
    return {
      ...view.data,
      id: 'draft',
      createdAt: new Date().toISOString(),
      syncedToCloud: false,
    };
  };

  const handleCopySingleSheets = async () => {
    if (!activeView) {
      return;
    }
    try {
      const tsv = formatReceiptsAsTsvForSheets(
        [toExportableRecord(activeView)],
        locale,
        categoryLabels,
      );
      await navigator.clipboard.writeText(tsv);
      triggerHaptic('light');
      setCopiedSingle(true);
      window.setTimeout(() => setCopiedSingle(false), 2000);
    } catch {
      // Clipboard-Fehler in restriktivem WebView ignorieren
    }
  };

  const handleExportSingleCsv = () => {
    if (!activeView) {
      return;
    }
    triggerHaptic('light');
    const record = toExportableRecord(activeView);
    downloadReceiptsCsv(
      [record],
      `${record.receiptDate}-${record.merchant}`,
      locale,
      categoryLabels,
    );
  };

  const handleCopyAllSheets = async () => {
    if (receipts.length === 0) {
      return;
    }
    try {
      const tsv = formatReceiptsAsTsvForSheets(receipts, locale, categoryLabels);
      await navigator.clipboard.writeText(tsv);
      triggerHaptic('light');
      setCopiedAll(true);
      window.setTimeout(() => setCopiedAll(false), 2000);
    } catch {
      // Clipboard-Fehler in restriktivem WebView ignorieren
    }
  };

  const handleExportAllCsv = () => {
    if (receipts.length === 0) {
      return;
    }
    triggerHaptic('light');
    const dateSlug = new Date().toISOString().slice(0, 10);
    downloadReceiptsCsv(receipts, `all-receipts-${dateSlug}`, locale, categoryLabels);
  };

  const handleInspectSaved = (record: SavedReceiptRecord) => {
    triggerHaptic('light');
    setActiveView({ kind: 'saved', data: record });
    setCopiedSingle(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteSaved = async (id: string) => {
    triggerHaptic('medium');
    await deleteReceipt(id, session.householdId);
    setReceipts((prev) => prev.filter((item) => item.id !== id));
    if (activeView?.kind === 'saved' && activeView.data.id === id) {
      setActiveView(null);
    }
  };

  const ledgerTotals = useMemo(() => {
    let eur = 0;
    let eurCount = 0;
    let pln = 0;
    let plnCount = 0;

    for (const r of receipts) {
      if (r.currency === 'PLN') {
        pln += r.totalAmount;
        plnCount += 1;
      } else {
        eur += r.totalAmount;
        eurCount += 1;
      }
    }

    return { eur, eurCount, pln, plnCount };
  }, [receipts]);

  const categoryBreakdown = useMemo(() => {
    if (!activeView) {
      return [];
    }
    const entries: Array<{ category: ReceiptCategory; amount: number }> = [];
    for (const cat of ALL_CATEGORIES) {
      const value = activeView.data.categoryTotals[cat];
      if (typeof value === 'number' && value !== 0) {
        entries.push({ category: cat, amount: value });
      }
    }
    entries.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    return entries;
  }, [activeView]);

  const maxCategoryAbs = useMemo(() => {
    let maxVal = 1;
    for (const entry of categoryBreakdown) {
      maxVal = Math.max(maxVal, Math.abs(entry.amount));
    }
    return maxVal;
  }, [categoryBreakdown]);

  const isPhotoSlotsFull = selectedImages.length >= MAX_MULTI_PHOTOS;
  const cameraButtonLabel =
    selectedImages.length > 0 && selectedImages.length < MAX_MULTI_PHOTOS
      ? `${t('vision.addAngleCamera')} (${selectedImages.length}/${MAX_MULTI_PHOTOS})`
      : t('receipts.cameraBtn');

  return (
    <section className="space-y-4">
      {/* 1. Capture & Scan Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <Receipt className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('nav.receipts')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{t('receipts.title')}</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {t('receipts.subtitle')}
            </p>
          </div>

          {activeView && (
            <button
              type="button"
              onClick={handleNewScan}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('receipts.newScan')}</span>
            </button>
          )}
        </div>

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        {!activeView && (
          <form onSubmit={(e) => void handleScanSubmit(e)} className="mt-4 space-y-3.5">
            <div className="space-y-1.5 rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                <span>{t('vision.hdBadge')}</span>
              </span>
              <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                {t('vision.multiHintReceipts')}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isCompressing || isScanning || isPhotoSlotsFull}
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3.5 py-3 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{cameraButtonLabel}</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={isCompressing || isScanning || isPhotoSlotsFull}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t('receipts.libraryBtn')}</span>
              </button>
            </div>

            {isCompressing && (
              <p className="rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                {t('receipts.compressing')}
              </p>
            )}

            {selectedImages.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                    {selectedImages.length}/{MAX_MULTI_PHOTOS} {t('vision.photosCount')}
                  </span>
                  {selectedImages.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic('light');
                        setSelectedImages([]);
                      }}
                      className="text-[11px] font-semibold text-rose-600 transition active:scale-95 dark:text-rose-400"
                    >
                      {t('vision.clearAllPhotos')}
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {selectedImages.map((img, idx) => (
                    <div
                      key={`${img.width}-${img.byteSize}-${idx}`}
                      className="relative aspect-square overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <img
                        src={img.previewUrl}
                        alt={`${t('receipts.photoPreviewAlt')} #${idx + 1}`}
                        className="h-full w-full object-cover"
                      />
                      <span className="absolute top-1.5 left-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
                        #{idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemovePhotoAt(idx)}
                        aria-label={`${t('receipts.removePhoto')} #${idx + 1}`}
                        className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/75 text-white backdrop-blur-md transition active:scale-95"
                      >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="absolute inset-x-1.5 bottom-1.5 truncate rounded-full bg-black/70 px-1.5 py-0.5 text-center text-[10px] font-medium text-white backdrop-blur-md">
                        {Math.max(1, Math.round(img.byteSize / 1024))} KB
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                {t('receipts.noteLabel')}
              </span>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('receipts.notePlaceholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
            </label>

            {scanError && (
              <div className="space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{scanError.message}</span>
                </div>
                {scanError.isUnauth && (
                  <button
                    type="button"
                    onClick={() => navigate('/vault')}
                    className="inline-flex items-center rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition active:scale-95"
                  >
                    {t('receipts.errUnauthLink')}
                  </button>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={isScanning || isCompressing}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span>{isScanning ? t('receipts.scanning') : t('receipts.scanBtn')}</span>
            </button>
          </form>
        )}
      </div>

      {/* 2. Interactive Receipt Review & Category Split Card */}
      {activeView && (
        <div className="space-y-4">
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  {formatMoney(activeView.data.totalAmount, activeView.data.currency)}
                </span>
                <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {activeView.data.items.length} {t('receipts.itemsCount')}
                </span>
              </div>

              {activeView.kind === 'saved' && (
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${
                    activeView.data.syncedToCloud
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                  }`}
                >
                  {activeView.data.syncedToCloud ? (
                    <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {activeView.data.syncedToCloud
                      ? t('receipts.syncCloud')
                      : t('receipts.syncLocal')}
                  </span>
                </span>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block space-y-1 sm:col-span-1">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('receipts.merchantLabel')}
                </span>
                <input
                  type="text"
                  value={activeView.data.merchant}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateActiveData((prev) => ({ ...prev, merchant: val }));
                  }}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('receipts.dateLabel')}
                </span>
                <input
                  type="date"
                  value={activeView.data.receiptDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    updateActiveData((prev) => ({ ...prev, receiptDate: val }));
                  }}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  {t('receipts.currencyLabel')}
                </span>
                <select
                  value={activeView.data.currency}
                  onChange={(e) => {
                    const nextCurrency: ReceiptCurrency =
                      e.target.value === 'PLN' ? 'PLN' : 'EUR';
                    updateActiveData((prev) => ({ ...prev, currency: nextCurrency }));
                  }}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                >
                  <option value="EUR">EUR (€)</option>
                  <option value="PLN">PLN (zł)</option>
                </select>
              </label>
            </div>

            {/* Category Split Breakdown */}
            {categoryBreakdown.length > 0 && (
              <div className="mt-4 space-y-2.5 rounded-2xl bg-zinc-50 p-3.5 dark:bg-zinc-800/60">
                <div className="flex items-center justify-between text-xs font-semibold text-zinc-700 dark:text-zinc-200">
                  <span>{t('receipts.categorySplitTitle')}</span>
                  <span>
                    {t('receipts.totalLabel')}:{' '}
                    {formatMoney(activeView.data.totalAmount, activeView.data.currency)}
                  </span>
                </div>

                <div className="space-y-2">
                  {categoryBreakdown.map(({ category, amount }) => {
                    const widthPct = Math.max(
                      6,
                      Math.min(100, Math.round((Math.abs(amount) / maxCategoryAbs) * 100)),
                    );
                    const isDiscount = amount < 0 || category === 'deposit_discount';
                    return (
                      <div key={category} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-zinc-700 dark:text-zinc-300">
                            {categoryLabels[category]}
                          </span>
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                            {formatMoney(amount, activeView.data.currency)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                          <div
                            className={`h-full rounded-full ${
                              isDiscount ? 'bg-amber-500' : 'bg-emerald-500'
                            }`}
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Line Items Table/List */}
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                <span>
                  {t('receipts.itemsTitle')} ({t('receipts.colItem')} / {t('receipts.colQty')})
                </span>
                <span>{t('receipts.colPrice')}</span>
              </div>

              {activeView.data.items.length === 0 ? (
                <p className="rounded-2xl bg-zinc-50 px-3.5 py-3 text-xs text-zinc-500 dark:bg-zinc-800/50 dark:text-zinc-400">
                  {t('receipts.itemsEmpty')}
                </p>
              ) : (
                <div className="space-y-2">
                  {activeView.data.items.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-zinc-200/70 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-800/40"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {item.name}
                          </p>
                          <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                            {item.quantity} ×{' '}
                            {formatMoney(item.unitPrice, activeView.data.currency)}
                          </p>
                        </div>

                        <span className="shrink-0 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {formatMoney(item.totalPrice, activeView.data.currency)}
                        </span>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2">
                        <select
                          value={item.category}
                          onChange={(e) =>
                            handleChangeItemCategory(
                              item.id,
                              e.target.value as ReceiptCategory,
                            )
                          }
                          aria-label={item.name}
                          className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-2.5 py-1.5 text-base text-zinc-800 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                        >
                          {ALL_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {categoryLabels[cat]}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => handleRemoveLineItem(item.id)}
                          aria-label={t('receipts.removeItem')}
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Action Bar */}
            <div className="mt-4 space-y-2">
              {activeView.kind === 'draft' ? (
                <button
                  type="button"
                  onClick={() => void handleSaveReceipt()}
                  disabled={isSaving}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
                >
                  <Save className="h-4 w-4" aria-hidden="true" />
                  <span>{isSaving ? t('receipts.saving') : t('receipts.saveBtn')}</span>
                </button>
              ) : (
                <div className="inline-flex w-full items-center justify-center gap-1.5 rounded-2xl bg-emerald-500/10 px-4 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>{t('receipts.savedBadge')}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopySingleSheets()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  {copiedSingle ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedSingle ? t('receipts.copied') : t('receipts.copySheets')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleExportSingleCsv}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('receipts.exportCsv')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Household Receipt Ledger Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <h2 className="text-base font-semibold tracking-tight">
              {t('receipts.ledgerTitle')}
            </h2>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {ledgerTotals.eurCount > 0 && (
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                {formatMoney(ledgerTotals.eur, 'EUR')}
              </span>
            )}
            {ledgerTotals.plnCount > 0 && (
              <span className="rounded-full bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:text-sky-300">
                {formatMoney(ledgerTotals.pln, 'PLN')}
              </span>
            )}
          </div>
        </div>

        {receipts.length > 0 && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleCopyAllSheets()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            >
              {copiedAll ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {copiedAll ? t('receipts.copied') : t('receipts.copyAllSheets')}
              </span>
            </button>

            <button
              type="button"
              onClick={handleExportAllCsv}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('receipts.exportAllCsv')}</span>
            </button>
          </div>
        )}

        {receipts.length === 0 ? (
          <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
            {t('receipts.ledgerEmpty')}
          </p>
        ) : (
          <div className="mt-3 space-y-2">
            {receipts.map((record) => (
              <div
                key={record.id}
                className="flex items-center justify-between gap-2 rounded-2xl border border-zinc-200/70 bg-zinc-50/70 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/40"
              >
                <button
                  type="button"
                  onClick={() => handleInspectSaved(record)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-2">
                    <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {record.merchant}
                    </p>
                    {record.syncedToCloud ? (
                      <Cloud className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden="true" />
                    ) : (
                      <HardDrive className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden="true" />
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    {record.receiptDate} · {record.items.length} {t('receipts.itemsCount')}
                  </p>
                </button>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {formatMoney(record.totalAmount, record.currency)}
                  </span>

                  <button
                    type="button"
                    onClick={() => void handleDeleteSaved(record.id)}
                    aria-label={t('receipts.deleteReceipt')}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}