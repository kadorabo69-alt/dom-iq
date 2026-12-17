import {
  AlertTriangle,
  Camera,
  Check,
  Copy,
  History,
  ImagePlus,
  MessageCircle,
  Plus,
  Send,
  Share2,
  ShoppingBag,
  Sparkles,
  Sprout,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import type { TranslationKey } from '../../i18n/dictionaries';
import { GeminiRouterError } from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import {
  compressImageForAi,
  type CompressedImageResult,
} from '../../lib/media/imageCompressor';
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

function createDiagnosisId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `diag-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function DiagnosticsModule() {
  const { locale, t } = useI18n();
  const { refreshStatus } = useAuth();
  const navigate = useNavigate();

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedImage, setSelectedImage] = useState<CompressedImageResult | null>(null);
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

  const mapRouterError = (err: unknown, fallbackKey: TranslationKey): {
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

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setAnalyzeError(null);
    setIsCompressing(true);
    try {
      const compressed = await compressImageForAi(file, 1024, 0.8);
      setSelectedImage(compressed);
      triggerHaptic('light');
    } catch {
      setAnalyzeError({ message: t('diagnostics.errImage'), isUnauth: false });
    } finally {
      setIsCompressing(false);
    }
  };

  const handleRemovePhoto = () => {
    triggerHaptic('light');
    setSelectedImage(null);
  };

  const handleResetDiagnosis = () => {
    triggerHaptic('light');
    setActiveEntry(null);
    setSelectedImage(null);
    setNote('');
    setAnalyzeError(null);
    setQaError(null);
    setQaInput('');
    setShoppingCopied(false);
  };

  const handleAnalyze = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAnalyzeError(null);

    if (!selectedImage && !note.trim()) {
      setAnalyzeError({ message: t('diagnostics.inputRequired'), isUnauth: false });
      return;
    }

    triggerHaptic('light');
    setIsAnalyzing(true);

    try {
      const response = await analyzeDiagnosticCase({
        locale,
        image: selectedImage,
        userNote: note,
      });

      const entry: SavedDiagnosisEntry = {
        id: createDiagnosisId(),
        createdAt: new Date().toISOString(),
        locale,
        userNote: note.trim(),
        hadPhoto: Boolean(selectedImage),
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
        image: activeEntry.hadPhoto ? selectedImage : null,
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
    setSelectedImage(null);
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

  return (
    <section className="space-y-4">
      {/* Header & Capture Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <Sprout className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('nav.diagnostics')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{t('diagnostics.title')}</h1>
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

        {/* Hidden Camera & Library Inputs */}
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
          className="hidden"
          onChange={(e) => void handleFileChange(e)}
        />

        {!activeEntry && (
          <form onSubmit={(e) => void handleAnalyze(e)} className="mt-4 space-y-3.5">
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isCompressing || isAnalyzing}
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-3.5 py-3 text-xs font-semibold text-white transition active:scale-[0.98] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                <Camera className="h-4 w-4" aria-hidden="true" />
                <span>{t('diagnostics.cameraBtn')}</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={isCompressing || isAnalyzing}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-3 text-xs font-semibold text-zinc-800 transition active:scale-[0.98] disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                <ImagePlus className="h-4 w-4" aria-hidden="true" />
                <span>{t('diagnostics.libraryBtn')}</span>
              </button>
            </div>

            {isCompressing && (
              <p className="rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                {t('diagnostics.compressing')}
              </p>
            )}

            {selectedImage && (
              <div className="relative overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950">
                <img
                  src={selectedImage.previewUrl}
                  alt={t('diagnostics.photoPreviewAlt')}
                  className="max-h-60 w-full object-cover"
                />
                <div className="absolute inset-x-2.5 bottom-2.5 flex items-center justify-between gap-2">
                  <span className="rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md">
                    {selectedImage.mimeType === 'image/webp' ? 'WebP' : 'JPEG'} ·{' '}
                    {Math.max(1, Math.round(selectedImage.byteSize / 1024))} KB
                  </span>

                  <button
                    type="button"
                    onClick={handleRemovePhoto}
                    aria-label={t('diagnostics.removePhoto')}
                    className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur-md transition active:scale-95"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('diagnostics.removePhoto')}</span>
                  </button>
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
          {/* Summary & Safety Alert */}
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
                  <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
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

          {/* Step-by-Step Plan */}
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

          {/* Shopping List */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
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

          {/* Follow-Up Q&A */}
          <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
            <div className="flex items-center gap-2">
              <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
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
                <span>{isAskingQa ? t('diagnostics.qaSending') : t('diagnostics.qaSend')}</span>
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
    </section>
  );
}