import {
  AlertTriangle,
  CalendarClock,
  Camera,
  Check,
  Cloud,
  Copy,
  HardDrive,
  History,
  ImagePlus,
  MessageCircle,
  Plus,
  Send,
  Share2,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Sprout,
  Trash2,
  Wrench,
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
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import type { TranslationKey } from '../../i18n/dictionaries';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import {
  compressFilesForAi,
  MAX_MULTI_PHOTOS,
  type CompressedImageResult,
} from '../../lib/media/imageCompressor';
import {
  computeWarrantyStatus,
  deleteAppliance,
  loadAppliances,
  saveAppliance,
  scanApplianceNameplateOrInvoice,
  type ApplianceCurrency,
  type ApplianceRecord,
  type ApplianceRoomZone,
  type ExtractedApplianceDraft,
  type WarrantyHealth,
} from './applianceService';
import {
  analyzeDiagnosticCase,
  askDiagnosticFollowUp,
  buildShoppingWhatsAppUrl,
  deleteDiagnosisEntry,
  formatShoppingListText,
  loadDiagnosisHistory,
  saveDiagnosisEntry,
  type DiagnosisConfidence,
  type DiagnosisUrgency,
  type SavedDiagnosisEntry,
} from './diagnosticsService';

const URGENCY_CLASSES: Record<DiagnosisUrgency, string> = {
  low: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  medium: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  critical: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
};

const URGENCY_KEYS: Record<DiagnosisUrgency, TranslationKey> = {
  low: 'diagnostics.urgency.low',
  medium: 'diagnostics.urgency.medium',
  critical: 'diagnostics.urgency.critical',
};

const CONFIDENCE_KEYS: Record<DiagnosisConfidence, TranslationKey> = {
  high: 'diagnostics.confidence.high',
  medium: 'diagnostics.confidence.medium',
  low: 'diagnostics.confidence.low',
};

const WARRANTY_BADGE_CLASSES: Record<WarrantyHealth, string> = {
  active: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  expiring: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  expired: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  unknown: 'bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
};

const WARRANTY_STATUS_KEYS: Record<WarrantyHealth, TranslationKey> = {
  active: 'appliances.status.active',
  expiring: 'appliances.status.expiring',
  expired: 'appliances.status.expired',
  unknown: 'appliances.status.unknown',
};

const ROOM_ZONES: readonly ApplianceRoomZone[] = [
  'kitchen',
  'bathroom',
  'living',
  'workshop',
  'garden',
] as const;

const ROOM_ZONE_KEYS: Record<ApplianceRoomZone, TranslationKey> = {
  kitchen: 'appliances.room.kitchen',
  bathroom: 'appliances.room.bathroom',
  living: 'appliances.room.living',
  workshop: 'appliances.room.workshop',
  garden: 'appliances.room.garden',
};

const EMPTY_APPLIANCE_DRAFT: ExtractedApplianceDraft = {
  nameDe: '',
  namePl: '',
  brand: '',
  modelNumber: '',
  serialNumber: '',
  merchant: '',
  purchaseDate: '',
  warrantyMonths: 24,
  purchasePrice: null,
  currency: 'EUR',
  roomZone: 'kitchen',
  notes: '',
};

function createDiagnosisId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `diag-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function DiagnosticsModule() {
  const { locale, t } = useI18n();
  const { session, refreshStatus } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const activeTab =
    searchParams.get('tab') === 'appliances' ? 'appliances' : 'diagnose';

  // Diagnostics Capture Refs & State
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedImages, setSelectedImages] = useState<Array<CompressedImageResult>>([]);
  const [isCompressing, setIsCompressing] = useState(false);
  const [note, setNote] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);

  const [activeEntry, setActiveEntry] = useState<SavedDiagnosisEntry | null>(null);
  const [history, setHistory] = useState<SavedDiagnosisEntry[]>(() =>
    loadDiagnosisHistory(),
  );

  const [shoppingCopied, setShoppingCopied] = useState(false);
  const [qaInput, setQaInput] = useState('');
  const [isAskingQa, setIsAskingQa] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);

  // Appliances & Warranty Vault Refs & State
  const applianceCameraRef = useRef<HTMLInputElement | null>(null);
  const applianceGalleryRef = useRef<HTMLInputElement | null>(null);

  const [appliances, setAppliances] = useState<ApplianceRecord[]>([]);
  const [applianceFormOpen, setApplianceFormOpen] = useState(false);
  const [applianceDraft, setApplianceDraft] =
    useState<ExtractedApplianceDraft>(EMPTY_APPLIANCE_DRAFT);
  const [applianceImages, setApplianceImages] = useState<Array<CompressedImageResult>>([]);
  const [isCompressingAppliance, setIsCompressingAppliance] = useState(false);
  const [warrantyMonthsInput, setWarrantyMonthsInput] = useState('24');
  const [priceInput, setPriceInput] = useState('');
  const [isScanningAppliance, setIsScanningAppliance] = useState(false);
  const [applianceScanNotice, setApplianceScanNotice] = useState(false);
  const [isSavingAppliance, setIsSavingAppliance] = useState(false);
  const [applianceError, setApplianceError] = useState<{
    message: string;
    isUnauth: boolean;
  } | null>(null);
  const [copiedApplianceId, setCopiedApplianceId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function loadVault() {
      const loaded = await loadAppliances(session.householdId);
      if (active) {
        setAppliances(loaded);
      }
    }
    void loadVault();
    return () => {
      active = false;
    };
  }, [session.householdId]);

  const roomLabels = useMemo<Record<ApplianceRoomZone, string>>(
    () => ({
      kitchen: t(ROOM_ZONE_KEYS.kitchen),
      bathroom: t(ROOM_ZONE_KEYS.bathroom),
      living: t(ROOM_ZONE_KEYS.living),
      workshop: t(ROOM_ZONE_KEYS.workshop),
      garden: t(ROOM_ZONE_KEYS.garden),
    }),
    [t],
  );

  const mapRouterError = (
    err: unknown,
    fallbackKey: TranslationKey,
  ): {
    message: string;
    isUnauth: boolean;
  } => {
    if (err instanceof GeminiRouterError) {
      if (err.code === 'UNAUTHENTICATED') {
        return { message: t('diagnostics.errUnauth'), isUnauth: true };
      }
      if (err.code === 'DAILY_QUOTA_EXCEEDED') {
        return { message: t('diagnostics.errQuota'), isUnauth: false };
      }
      if (err.code === 'RATE_LIMITED') {
        return { message: t('diagnostics.errRate'), isUnauth: false };
      }
    }
    return { message: t(fallbackKey), isUnauth: false };
  };

  const switchTab = (tab: 'diagnose' | 'appliances') => {
    triggerHaptic('light');
    if (tab === 'appliances') {
      setSearchParams({ tab: 'appliances' });
    } else {
      setSearchParams({});
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    const remainingSlots = MAX_MULTI_PHOTOS - selectedImages.length;
    if (pickedFiles.length === 0 || remainingSlots <= 0) {
      return;
    }

    setAnalyzeError(null);
    setIsCompressing(true);
    try {
      const compressedList = await compressFilesForAi(
        pickedFiles,
        remainingSlots,
        1920,
        0.88,
      );
      if (compressedList.length > 0) {
        setSelectedImages((prev) =>
          [...prev, ...compressedList].slice(0, MAX_MULTI_PHOTOS),
        );
        triggerHaptic('light');
      }
    } catch {
      setAnalyzeError({ message: t('diagnostics.errImage'), isUnauth: false });
    } finally {
      setIsCompressing(false);
    }
  };

  const handleRemovePhotoAt = (index: number) => {
    triggerHaptic('light');
    setSelectedImages((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleResetDiagnosis = () => {
    triggerHaptic('light');
    setActiveEntry(null);
    setSelectedImages([]);
    setNote('');
    setAnalyzeError(null);
    setQaError(null);
    setQaInput('');
    setShoppingCopied(false);
  };

  const handleAnalyze = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAnalyzeError(null);

    if (selectedImages.length === 0 && !note.trim()) {
      setAnalyzeError({ message: t('diagnostics.inputRequired'), isUnauth: false });
      return;
    }

    triggerHaptic('light');
    setIsAnalyzing(true);

    try {
      const response = await analyzeDiagnosticCase({
        locale,
        images: selectedImages,
        userNote: note,
      });

      const entry: SavedDiagnosisEntry = {
        id: createDiagnosisId(),
        createdAt: new Date().toISOString(),
        locale,
        userNote: note.trim(),
        hadPhoto: selectedImages.length > 0,
        result: response.diagnosis,
        checkedSteps: [],
        checkedShopping: [],
        qaThread: [],
      };

      const nextHistory = saveDiagnosisEntry(entry);
      setHistory(nextHistory);
      setActiveEntry(entry);
      setQaError(null);
      setShoppingCopied(false);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setAnalyzeError(mapRouterError(err, 'diagnostics.errGeneric'));
    } finally {
      setIsAnalyzing(false);
    }
  };

  const toggleStep = (stepNumber: number) => {
    if (!activeEntry) {
      return;
    }
    triggerHaptic('light');

    const exists = activeEntry.checkedSteps.includes(stepNumber);
    const checkedSteps = exists
      ? activeEntry.checkedSteps.filter((n) => n !== stepNumber)
      : [...activeEntry.checkedSteps, stepNumber];

    const updated: SavedDiagnosisEntry = { ...activeEntry, checkedSteps };
    setActiveEntry(updated);
    setHistory(saveDiagnosisEntry(updated));
  };

  const toggleShoppingItem = (index: number) => {
    if (!activeEntry) {
      return;
    }
    triggerHaptic('light');

    const exists = activeEntry.checkedShopping.includes(index);
    const checkedShopping = exists
      ? activeEntry.checkedShopping.filter((n) => n !== index)
      : [...activeEntry.checkedShopping, index];

    const updated: SavedDiagnosisEntry = { ...activeEntry, checkedShopping };
    setActiveEntry(updated);
    setHistory(saveDiagnosisEntry(updated));
  };

  const handleCopyShopping = async () => {
    if (!activeEntry) {
      return;
    }
    try {
      const text = formatShoppingListText(activeEntry.result, locale);
      await navigator.clipboard.writeText(text);
      triggerHaptic('light');
      setShoppingCopied(true);
      window.setTimeout(() => setShoppingCopied(false), 2000);
    } catch {
      // Clipboard-Fehler in restriktivem WebView ignorieren
    }
  };

  const submitFollowUpQuestion = async (rawQuestion: string) => {
    if (!activeEntry) {
      return;
    }
    const clean = rawQuestion.trim();
    if (!clean) {
      return;
    }

    triggerHaptic('light');
    setIsAskingQa(true);
    setQaError(null);

    try {
      const answer = await askDiagnosticFollowUp({
        locale,
        diagnosis: activeEntry.result,
        qaThread: activeEntry.qaThread,
        question: clean,
        images: activeEntry.hadPhoto
          ? selectedImages
          : new Array<CompressedImageResult>(),
      });

      const updated: SavedDiagnosisEntry = {
        ...activeEntry,
        qaThread: [
          ...activeEntry.qaThread,
          {
            question: clean,
            answer,
            createdAt: new Date().toISOString(),
          },
        ],
      };

      setActiveEntry(updated);
      setHistory(saveDiagnosisEntry(updated));
      setQaInput('');
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setQaError(mapRouterError(err, 'diagnostics.errFollowUp').message);
    } finally {
      setIsAskingQa(false);
    }
  };

  const handleQaSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitFollowUpQuestion(qaInput);
  };

  const handleOpenHistory = (entry: SavedDiagnosisEntry) => {
    triggerHaptic('light');
    setActiveEntry(entry);
    setSelectedImages([]);
    setAnalyzeError(null);
    setQaError(null);
    setShoppingCopied(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteHistory = (id: string) => {
    triggerHaptic('medium');
    const next = deleteDiagnosisEntry(id);
    setHistory(next);
    if (activeEntry?.id === id) {
      setActiveEntry(null);
    }
  };

  const formatTimestamp = (iso: string): string => {
    try {
      return new Date(iso).toLocaleDateString(locale === 'pl' ? 'pl-PL' : 'de-DE', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso.slice(0, 10);
    }
  };

  // Appliance & Warranty Vault Handlers
  const handleToggleApplianceForm = () => {
    triggerHaptic('light');
    setApplianceError(null);
    setApplianceFormOpen((prev) => {
      if (prev) {
        setApplianceImages([]);
        setApplianceScanNotice(false);
      }
      return !prev;
    });
  };

  const handleAppliancePhotoSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const pickedFiles = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = '';
    const remainingSlots = MAX_MULTI_PHOTOS - applianceImages.length;
    if (pickedFiles.length === 0 || remainingSlots <= 0) {
      return;
    }

    setApplianceError(null);
    setApplianceScanNotice(false);
    setIsCompressingAppliance(true);
    try {
      const compressedList = await compressFilesForAi(
        pickedFiles,
        remainingSlots,
        1920,
        0.9,
      );
      if (compressedList.length > 0) {
        setApplianceImages((prev) =>
          [...prev, ...compressedList].slice(0, MAX_MULTI_PHOTOS),
        );
        triggerHaptic('light');
      }
    } catch {
      setApplianceError({ message: t('diagnostics.errImage'), isUnauth: false });
    } finally {
      setIsCompressingAppliance(false);
    }
  };

  const handleRemoveAppliancePhotoAt = (index: number) => {
    triggerHaptic('light');
    setApplianceImages((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleRunApplianceScan = async () => {
    if (applianceImages.length === 0) {
      return;
    }

    setApplianceError(null);
    setApplianceScanNotice(false);
    setIsScanningAppliance(true);
    triggerHaptic('light');

    try {
      const extracted = await scanApplianceNameplateOrInvoice({
        locale,
        images: applianceImages,
      });

      setApplianceDraft(extracted);
      setWarrantyMonthsInput(String(extracted.warrantyMonths));
      setPriceInput(
        extracted.purchasePrice !== null ? String(extracted.purchasePrice) : '',
      );
      setApplianceScanNotice(true);
      triggerHaptic('success');
      void refreshStatus();
    } catch (err) {
      setApplianceError(mapRouterError(err, 'diagnostics.errGeneric'));
    } finally {
      setIsScanningAppliance(false);
    }
  };

  const handleSaveApplianceSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setApplianceError(null);

    const parsedMonths = Number(warrantyMonthsInput.replace(/[^0-9]/g, ''));
    const warrantyMonths =
      Number.isFinite(parsedMonths) && parsedMonths >= 0
        ? Math.min(240, parsedMonths)
        : 24;

    const normalizedPriceText = priceInput.replace(',', '.').trim();
    const parsedPrice = normalizedPriceText ? Number(normalizedPriceText) : null;
    const purchasePrice =
      parsedPrice !== null && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? Math.round((parsedPrice + Number.EPSILON) * 100) / 100
        : null;

    triggerHaptic('light');
    setIsSavingAppliance(true);
    try {
      const saved = await saveAppliance(
        {
          ...applianceDraft,
          warrantyMonths,
          purchasePrice,
        },
        session.householdId,
      );
      setAppliances((prev) => [saved, ...prev.filter((a) => a.id !== saved.id)]);
      setApplianceDraft(EMPTY_APPLIANCE_DRAFT);
      setApplianceImages([]);
      setWarrantyMonthsInput('24');
      setPriceInput('');
      setApplianceScanNotice(false);
      setApplianceFormOpen(false);
      triggerHaptic('success');
    } finally {
      setIsSavingAppliance(false);
    }
  };

  const handleDeleteAppliance = async (id: string) => {
    triggerHaptic('medium');
    setAppliances((prev) => prev.filter((item) => item.id !== id));
    await deleteAppliance(id, session.householdId);
  };

  const handleCopyApplianceSerial = async (item: ApplianceRecord) => {
    const payload = [item.brand, item.modelNumber, item.serialNumber]
      .filter(Boolean)
      .join(' · ');
    if (!payload) {
      return;
    }
    try {
      await navigator.clipboard.writeText(payload);
      triggerHaptic('light');
      setCopiedApplianceId(item.id);
      window.setTimeout(() => setCopiedApplianceId(null), 2000);
    } catch {
      // Clipboard-Fehler still ignorieren
    }
  };

  const handleDiagnoseAppliance = (item: ApplianceRecord) => {
    const deviceName = locale === 'pl' ? item.namePl : item.nameDe;
    const modelPart = [item.brand, item.modelNumber].filter(Boolean).join(' ');
    const prefix = modelPart ? `${deviceName} (${modelPart})` : deviceName;

    setActiveEntry(null);
    setSelectedImages([]);
    setAnalyzeError(null);
    setNote(`${prefix}: `);
    switchTab('diagnose');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const formatAppliancePrice = (
    price: number | null,
    currency: ApplianceCurrency,
  ): string | null => {
    if (price === null) {
      return null;
    }
    try {
      return new Intl.NumberFormat(locale === 'pl' ? 'pl-PL' : 'de-DE', {
        style: 'currency',
        currency,
      }).format(price);
    } catch {
      return `${price.toFixed(2)} ${currency}`;
    }
  };

  const isDiagnoseSlotsFull = selectedImages.length >= MAX_MULTI_PHOTOS;
  const diagnoseCameraLabel =
    selectedImages.length > 0 && selectedImages.length < MAX_MULTI_PHOTOS
      ? `${t('vision.addAngleCamera')} (${selectedImages.length}/${MAX_MULTI_PHOTOS})`
      : t('diagnostics.cameraBtn');

  const isApplianceSlotsFull = applianceImages.length >= MAX_MULTI_PHOTOS;
  const applianceCameraLabel =
    applianceImages.length > 0 && applianceImages.length < MAX_MULTI_PHOTOS
      ? `${t('vision.addAngleCamera')} (${applianceImages.length}/${MAX_MULTI_PHOTOS})`
      : t('appliances.scanCameraBtn');

  return (
    <section className="space-y-4">
      {/* Top iOS Segmented Switcher */}
      <div className="grid grid-cols-2 gap-1 rounded-2xl border border-zinc-200/80 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-900">
        <button
          type="button"
          onClick={() => switchTab('diagnose')}
          className={[
            'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition',
            activeTab === 'diagnose'
              ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
          ].join(' ')}
        >
          <Sprout className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          <span>{t('diagnostics.tab.diagnose')}</span>
        </button>

        <button
          type="button"
          onClick={() => switchTab('appliances')}
          className={[
            'inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold transition',
            activeTab === 'appliances'
              ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
          ].join(' ')}
        >
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
          <span>
            {t('diagnostics.tab.appliances')}
            {appliances.length > 0 ? ` (${appliances.length})` : ''}
          </span>
        </button>
      </div>

      {activeTab === 'diagnose' ? (
        <>
          {/* Header & Capture Card */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  <Sprout className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('nav.diagnostics')}</span>
                </div>
                <h1 className="text-xl font-semibold tracking-tight">
                  {t('diagnostics.title')}
                </h1>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  {t('diagnostics.subtitle')}
                </p>
              </div>

              {activeEntry && (
                <button
                  type="button"
                  onClick={handleResetDiagnosis}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-700 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('diagnostics.newDiagnosis')}</span>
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

            {!activeEntry && (
              <form onSubmit={(e) => void handleAnalyze(e)} className="mt-4 space-y-3.5">
                <div className="space-y-1.5 rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    <span>{t('vision.hdBadge')}</span>
                  </span>
                  <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                    {t('vision.multiHintDiagnostics')}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => cameraInputRef.current?.click()}
                    disabled={isCompressing || isAnalyzing || isDiagnoseSlotsFull}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3.5 py-3 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{diagnoseCameraLabel}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => galleryInputRef.current?.click()}
                    disabled={isCompressing || isAnalyzing || isDiagnoseSlotsFull}
                    className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                  >
                    <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t('diagnostics.libraryBtn')}</span>
                  </button>
                </div>

                {isCompressing && (
                  <p className="rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {t('diagnostics.compressing')}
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
                            alt={`${t('diagnostics.photoPreviewAlt')} #${idx + 1}`}
                            className="h-full w-full object-cover"
                          />
                          <span className="absolute top-1.5 left-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
                            #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemovePhotoAt(idx)}
                            aria-label={`${t('diagnostics.removePhoto')} #${idx + 1}`}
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
                    {t('diagnostics.noteLabel')}
                  </span>
                  <textarea
                    rows={3}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t('diagnostics.notePlaceholder')}
                    className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                  />
                </label>

                {analyzeError && (
                  <div className="space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{analyzeError.message}</span>
                    </div>
                    {analyzeError.isUnauth && (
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

                <button
                  type="submit"
                  disabled={isAnalyzing || isCompressing}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {isAnalyzing ? t('diagnostics.analyzing') : t('diagnostics.analyzeBtn')}
                  </span>
                </button>
              </form>
            )}
          </div>

          {/* Active Diagnosis Result */}
          {activeEntry && (
            <div className="space-y-4">
              <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                    {activeEntry.result.category === 'plant' ? (
                      <Sprout className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                    ) : (
                      <Wrench className="h-3.5 w-3.5 text-sky-500" aria-hidden="true" />
                    )}
                    <span>
                      {activeEntry.result.category === 'plant'
                        ? t('diagnostics.category.plant')
                        : t('diagnostics.category.diy')}
                    </span>
                  </span>

                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-semibold ${URGENCY_CLASSES[activeEntry.result.urgency]}`}
                  >
                    {t(URGENCY_KEYS[activeEntry.result.urgency])}
                  </span>

                  <span className="rounded-full bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                    {t(CONFIDENCE_KEYS[activeEntry.result.confidence])}
                  </span>
                </div>

                <h2 className="mt-3 text-lg font-semibold tracking-tight">
                  {activeEntry.result.title}
                </h2>

                {activeEntry.result.safetyWarning && (
                  <div className="mt-3 rounded-2xl border border-amber-300/70 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle
                        className="h-4 w-4 text-amber-600 dark:text-amber-400"
                        aria-hidden="true"
                      />
                      <span>{t('diagnostics.safetyTitle')}</span>
                    </div>
                    <p className="mt-1 leading-relaxed">{activeEntry.result.safetyWarning}</p>
                  </div>
                )}

                {activeEntry.result.summary && (
                  <p className="mt-3 text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                    {activeEntry.result.summary}
                  </p>
                )}
              </div>

              {activeEntry.result.steps.length > 0 && (
                <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
                  <h3 className="text-base font-semibold tracking-tight">
                    {t('diagnostics.stepsTitle')}
                  </h3>

                  <div className="mt-3 space-y-2.5">
                    {activeEntry.result.steps.map((step) => {
                      const isDone = activeEntry.checkedSteps.includes(step.stepNumber);
                      return (
                        <button
                          key={step.stepNumber}
                          type="button"
                          onClick={() => toggleStep(step.stepNumber)}
                          className={[
                            'flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left transition active:scale-[0.99]',
                            isDone
                              ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/50 dark:bg-emerald-950/25'
                              : 'border-zinc-200/80 bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-800/50',
                          ].join(' ')}
                        >
                          <span
                            className={[
                              'mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                              isDone
                                ? 'bg-emerald-600 text-white'
                                : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200',
                            ].join(' ')}
                          >
                            {isDone ? (
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              step.stepNumber
                            )}
                          </span>

                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-sm font-semibold ${isDone ? 'line-through opacity-70' : ''}`}
                            >
                              {step.title}
                            </p>
                            {step.detail && (
                              <p
                                className={`mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400 ${
                                  isDone ? 'opacity-70' : ''
                                }`}
                              >
                                {step.detail}
                              </p>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
                <div className="flex items-center gap-2">
                  <ShoppingBag
                    className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <h3 className="text-base font-semibold tracking-tight">
                    {t('diagnostics.shoppingTitle')}
                  </h3>
                </div>

                {activeEntry.result.shoppingList.length === 0 ? (
                  <p className="mt-2.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {t('diagnostics.shoppingEmpty')}
                  </p>
                ) : (
                  <>
                    <div className="mt-3 space-y-2">
                      {activeEntry.result.shoppingList.map((entry, idx) => {
                        const checked = activeEntry.checkedShopping.includes(idx);
                        return (
                          <button
                            key={`${entry.item}-${idx}`}
                            type="button"
                            onClick={() => toggleShoppingItem(idx)}
                            className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200/70 bg-zinc-50/70 px-3.5 py-2.5 text-left transition active:scale-[0.99] dark:border-zinc-800 dark:bg-zinc-800/40"
                          >
                            <span
                              className={[
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded-md border',
                                checked
                                  ? 'border-emerald-600 bg-emerald-600 text-white'
                                  : 'border-zinc-300 bg-white dark:border-zinc-600 dark:bg-zinc-900',
                              ].join(' ')}
                            >
                              {checked && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p
                                className={`text-xs font-semibold ${checked ? 'line-through opacity-60' : ''}`}
                              >
                                {entry.quantity} · {entry.item}
                              </p>
                              {entry.purpose && (
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {entry.purpose}
                                </p>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyShopping()}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                      >
                        {shoppingCopied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {shoppingCopied
                            ? t('diagnostics.shoppingCopied')
                            : t('diagnostics.shoppingCopy')}
                        </span>
                      </button>

                      <a
                        href={buildShoppingWhatsAppUrl(activeEntry.result, locale)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white transition active:scale-95"
                      >
                        <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('diagnostics.shoppingWhatsapp')}</span>
                      </a>
                    </div>
                  </>
                )}
              </div>

              <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
                <div className="flex items-center gap-2">
                  <MessageCircle
                    className="h-4 w-4 text-emerald-600 dark:text-emerald-400"
                    aria-hidden="true"
                  />
                  <h3 className="text-base font-semibold tracking-tight">
                    {t('diagnostics.qaTitle')}
                  </h3>
                </div>

                {activeEntry.result.followUpQuestions.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {activeEntry.result.followUpQuestions.map((q) => (
                      <button
                        key={q}
                        type="button"
                        disabled={isAskingQa}
                        onClick={() => void submitFollowUpQuestion(q)}
                        className="rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-left text-xs font-medium text-zinc-700 transition active:scale-95 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                )}

                {activeEntry.qaThread.length > 0 && (
                  <div className="mt-3 space-y-2.5">
                    {activeEntry.qaThread.map((turn, idx) => (
                      <div
                        key={`${turn.createdAt}-${idx}`}
                        className="space-y-1.5 rounded-2xl bg-zinc-50 p-3 text-xs dark:bg-zinc-800/60"
                      >
                        <p className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {turn.question}
                        </p>
                        <p className="leading-relaxed text-zinc-700 dark:text-zinc-300">
                          {turn.answer}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {qaError && (
                  <p className="mt-3 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
                    {qaError}
                  </p>
                )}

                <form onSubmit={handleQaSubmit} className="mt-3 flex gap-2">
                  <input
                    type="text"
                    value={qaInput}
                    onChange={(e) => setQaInput(e.target.value)}
                    placeholder={t('diagnostics.qaPlaceholder')}
                    className="min-w-0 flex-1 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                  />
                  <button
                    type="submit"
                    disabled={isAskingQa || !qaInput.trim()}
                    aria-label={t('diagnostics.qaSend')}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-2xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-95 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {isAskingQa ? t('diagnostics.qaSending') : t('diagnostics.qaSend')}
                    </span>
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* Offline History Card */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-zinc-500" aria-hidden="true" />
              <h2 className="text-base font-semibold tracking-tight">
                {t('diagnostics.historyTitle')}
              </h2>
            </div>

            {history.length === 0 ? (
              <p className="mt-2.5 text-xs text-zinc-500 dark:text-zinc-400">
                {t('diagnostics.historyEmpty')}
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {history.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200/70 bg-zinc-50/70 px-3.5 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/40"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {entry.result.title}
                      </p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span>{formatTimestamp(entry.createdAt)}</span>
                        {entry.hadPhoto && (
                          <span className="rounded-full bg-zinc-200/80 px-2 py-0.5 text-[10px] font-medium dark:bg-zinc-700">
                            {t('diagnostics.historyPhotoBadge')}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenHistory(entry)}
                        className="rounded-xl bg-zinc-900 px-2.5 py-1.5 text-[11px] font-semibold text-white transition active:scale-95 dark:bg-zinc-100 dark:text-zinc-900"
                      >
                        {t('diagnostics.historyOpen')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHistory(entry.id)}
                        aria-label={t('diagnostics.historyDelete')}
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
        </>
      ) : (
        <>
          {/* Appliances & Warranty Vault Header + Add/Scan Toggle */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('diagnostics.tab.appliances')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{t('appliances.title')}</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {t('appliances.subtitle')}
            </p>

            <button
              type="button"
              onClick={handleToggleApplianceForm}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition active:scale-[0.99]"
            >
              {applianceFormOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Plus className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {applianceFormOpen ? t('appliances.closeForm') : t('appliances.addBtn')}
              </span>
            </button>
          </div>

          {/* Add / Scan Appliance Form */}
          {applianceFormOpen && (
            <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
              <input
                ref={applianceCameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => void handleAppliancePhotoSelect(e)}
              />
              <input
                ref={applianceGalleryRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => void handleAppliancePhotoSelect(e)}
              />

              <div className="mb-3 space-y-1.5 rounded-2xl border border-emerald-200/70 bg-emerald-50/50 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>{t('vision.hdBadge')}</span>
                </span>
                <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                  {t('vision.multiHintAppliances')}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => applianceCameraRef.current?.click()}
                  disabled={
                    isCompressingAppliance || isScanningAppliance || isApplianceSlotsFull
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3 py-3 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{applianceCameraLabel}</span>
                </button>

                <button
                  type="button"
                  onClick={() => applianceGalleryRef.current?.click()}
                  disabled={
                    isCompressingAppliance || isScanningAppliance || isApplianceSlotsFull
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  <ImagePlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t('appliances.scanLibraryBtn')}</span>
                </button>
              </div>

              {isCompressingAppliance && (
                <p className="mt-3 rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {t('diagnostics.compressing')}
                </p>
              )}

              {applianceImages.length > 0 && (
                <div className="mt-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                      {applianceImages.length}/{MAX_MULTI_PHOTOS} {t('vision.photosCount')}
                    </span>
                    {applianceImages.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setApplianceImages([]);
                        }}
                        className="text-[11px] font-semibold text-rose-600 transition active:scale-95 dark:text-rose-400"
                      >
                        {t('vision.clearAllPhotos')}
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {applianceImages.map((img, idx) => (
                      <div
                        key={`${img.width}-${img.byteSize}-${idx}`}
                        className="relative aspect-square overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <img
                          src={img.previewUrl}
                          alt={`${t('appliances.title')} #${idx + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute top-1.5 left-1.5 rounded-full bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
                          #{idx + 1}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRemoveAppliancePhotoAt(idx)}
                          aria-label={`${t('diagnostics.removePhoto')} #${idx + 1}`}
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

                  <button
                    type="button"
                    onClick={() => void handleRunApplianceScan()}
                    disabled={isScanningAppliance || isCompressingAppliance}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
                  >
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {isScanningAppliance
                        ? t('appliances.scanning')
                        : t('appliances.runScanBtn')}
                    </span>
                  </button>
                </div>
              )}

              {applianceScanNotice && (
                <div className="mt-3 flex items-center gap-2 rounded-2xl bg-emerald-500/10 px-3.5 py-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  <Check className="h-4 w-4" aria-hidden="true" />
                  <span>{t('appliances.scanSuccess')}</span>
                </div>
              )}

              {applianceError && (
                <div className="mt-3 space-y-2 rounded-2xl bg-rose-500/10 p-3 text-xs font-medium text-rose-700 dark:text-rose-300">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{applianceError.message}</span>
                  </div>
                  {applianceError.isUnauth && (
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

              <form
                onSubmit={(e) => void handleSaveApplianceSubmit(e)}
                className="mt-4 space-y-3"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.nameDeLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.nameDe}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({ ...prev, nameDe: e.target.value }))
                      }
                      placeholder={t('appliances.namePlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.namePlLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.namePl}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({ ...prev, namePl: e.target.value }))
                      }
                      placeholder={t('appliances.namePlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.brandLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.brand}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({ ...prev, brand: e.target.value }))
                      }
                      placeholder={t('appliances.brandPlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.modelLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.modelNumber}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({
                          ...prev,
                          modelNumber: e.target.value,
                        }))
                      }
                      placeholder={t('appliances.modelPlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.serialLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.serialNumber}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({
                          ...prev,
                          serialNumber: e.target.value,
                        }))
                      }
                      placeholder={t('appliances.serialPlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.merchantLabel')}
                    </span>
                    <input
                      type="text"
                      value={applianceDraft.merchant}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({ ...prev, merchant: e.target.value }))
                      }
                      placeholder={t('appliances.merchantPlaceholder')}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.purchaseDateLabel')}
                    </span>
                    <input
                      type="date"
                      value={applianceDraft.purchaseDate}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({
                          ...prev,
                          purchaseDate: e.target.value,
                        }))
                      }
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.warrantyMonthsLabel')}
                    </span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={240}
                      value={warrantyMonthsInput}
                      onChange={(e) => setWarrantyMonthsInput(e.target.value)}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.priceLabel')}
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min={0}
                      value={priceInput}
                      onChange={(e) => setPriceInput(e.target.value)}
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('receipts.currencyLabel')}
                    </span>
                    <select
                      value={applianceDraft.currency}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({
                          ...prev,
                          currency: e.target.value === 'PLN' ? 'PLN' : 'EUR',
                        }))
                      }
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    >
                      <option value="EUR">EUR (€)</option>
                      <option value="PLN">PLN (zł)</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                      {t('appliances.roomLabel')}
                    </span>
                    <select
                      value={applianceDraft.roomZone}
                      onChange={(e) =>
                        setApplianceDraft((prev) => ({
                          ...prev,
                          roomZone: e.target.value as ApplianceRoomZone,
                        }))
                      }
                      className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                    >
                      {ROOM_ZONES.map((z) => (
                        <option key={z} value={z}>
                          {roomLabels[z]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    {t('appliances.notesLabel')}
                  </span>
                  <input
                    type="text"
                    value={applianceDraft.notes}
                    onChange={(e) =>
                      setApplianceDraft((prev) => ({ ...prev, notes: e.target.value }))
                    }
                    placeholder={t('appliances.notesPlaceholder')}
                    className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                  />
                </label>

                <button
                  type="submit"
                  disabled={isSavingAppliance || isScanningAppliance}
                  className="w-full rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
                >
                  {isSavingAppliance ? t('appliances.saving') : t('appliances.saveBtn')}
                </button>
              </form>
            </div>
          )}

          {/* Appliances & Warranty List */}
          {appliances.length === 0 ? (
            <div className="rounded-3xl border border-zinc-200/80 bg-white p-6 text-center shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
              <ShieldCheck className="mx-auto h-8 w-8 text-zinc-400" aria-hidden="true" />
              <p className="mt-2.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t('appliances.empty')}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {appliances.map((item) => {
                const warranty = computeWarrantyStatus(
                  item.purchaseDate,
                  item.warrantyMonths,
                );
                const primaryName = locale === 'pl' ? item.namePl : item.nameDe;
                const secondaryName = locale === 'pl' ? item.nameDe : item.namePl;
                const priceLabel = formatAppliancePrice(
                  item.purchasePrice,
                  item.currency,
                );
                const hasCopyable = Boolean(
                  item.brand || item.modelNumber || item.serialNumber,
                );

                return (
                  <div
                    key={item.id}
                    className="rounded-3xl border border-zinc-200/80 bg-white p-4 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${WARRANTY_BADGE_CLASSES[warranty.status]}`}
                        >
                          <CalendarClock className="h-3 w-3" aria-hidden="true" />
                          <span>{t(WARRANTY_STATUS_KEYS[warranty.status])}</span>
                          {warranty.expiresOn && (
                            <span>
                              · {t('appliances.untilLabel')} {warranty.expiresOn}
                            </span>
                          )}
                        </span>

                        <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                          {roomLabels[item.roomZone]}
                        </span>
                      </div>

                      {item.syncedToCloud ? (
                        <Cloud
                          className="h-3.5 w-3.5 text-emerald-500"
                          aria-hidden="true"
                        />
                      ) : (
                        <HardDrive
                          className="h-3.5 w-3.5 text-zinc-400"
                          aria-hidden="true"
                        />
                      )}
                    </div>

                    <h2 className="mt-2.5 text-base font-semibold tracking-tight">
                      {primaryName}
                    </h2>
                    {secondaryName.toLowerCase() !== primaryName.toLowerCase() && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400">
                        {secondaryName}
                      </p>
                    )}

                    {(item.brand || item.modelNumber || item.serialNumber) && (
                      <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                        {item.brand && (
                          <span className="rounded-lg bg-zinc-100 px-2 py-0.5 font-semibold dark:bg-zinc-800">
                            {item.brand}
                          </span>
                        )}
                        {item.modelNumber && (
                          <span className="rounded-lg bg-zinc-100 px-2 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                            {item.modelNumber}
                          </span>
                        )}
                        {item.serialNumber && (
                          <span className="rounded-lg bg-zinc-100 px-2 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                            S/N {item.serialNumber}
                          </span>
                        )}
                      </div>
                    )}

                    {(item.merchant || item.purchaseDate || priceLabel) && (
                      <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        {[item.merchant, item.purchaseDate, priceLabel]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}

                    {item.notes && (
                      <p className="mt-2 rounded-2xl bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800/50 dark:text-zinc-300">
                        {item.notes}
                      </p>
                    )}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleDiagnoseAppliance(item)}
                        className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition active:scale-95"
                      >
                        <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t('appliances.diagnoseBtn')}</span>
                      </button>

                      {hasCopyable && (
                        <button
                          type="button"
                          onClick={() => void handleCopyApplianceSerial(item)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                        >
                          {copiedApplianceId === item.id ? (
                            <Check
                              className="h-3.5 w-3.5 text-emerald-500"
                              aria-hidden="true"
                            />
                          ) : (
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {copiedApplianceId === item.id
                              ? t('appliances.copied')
                              : t('appliances.copySerial')}
                          </span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => void handleDeleteAppliance(item.id)}
                        aria-label={t('appliances.deleteBtn')}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-rose-600 transition hover:bg-rose-500/10 active:scale-95 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}