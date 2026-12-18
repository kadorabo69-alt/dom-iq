import {
  Check,
  Clock,
  Copy,
  Download,
  KeyRound,
  Lock,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../i18n/I18nContext';
import {
  GeminiRouterError,
  testAiConnection,
  type GeminiRouterResult,
} from '../../lib/ai/geminiRouter';
import { triggerHaptic } from '../../lib/haptics';
import { isValidGoogleAiKeyFormat } from '../../lib/security/byokVault';
import {
  buildInviteUrl,
  buildWhatsAppShareUrl,
  downloadHouseholdBackup,
} from '../../lib/security/householdService';

const BACKUP_TIMESTAMP_KEY = 'domiq:backup:lastAt';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function readLastBackupAt(): string | null {
  try {
    const raw = window.localStorage.getItem(BACKUP_TIMESTAMP_KEY);
    if (!raw) {
      return null;
    }
    const time = Date.parse(raw);
    return Number.isFinite(time) ? raw : null;
  } catch {
    return null;
  }
}

function writeLastBackupAt(iso: string): void {
  try {
    window.localStorage.setItem(BACKUP_TIMESTAMP_KEY, iso);
  } catch {
    // Safari Private Mode still ignorieren
  }
}

export default function VaultModule() {
  const { locale, t } = useI18n();
  const {
    session,
    status,
    isLoading,
    refreshStatus,
    verifyAdminPin,
    createInvite,
    saveFriendByokKey,
    clearFriendByokKey,
  } = useAuth();

  const [isRefreshing, setIsRefreshing] = useState(false);

  // Admin PIN State
  const [householdName, setHouseholdName] = useState('');
  const [pin, setPin] = useState('');
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  // WhatsApp Invite State
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // BYOK State
  const [byokInput, setByokInput] = useState('');
  const [byokSubmitting, setByokSubmitting] = useState(false);
  const [byokError, setByokError] = useState<string | null>(null);

  // AI Ping State
  const [aiTesting, setAiTesting] = useState(false);
  const [aiResult, setAiResult] = useState<GeminiRouterResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Local Backup Reminder State
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(() =>
    readLastBackupAt(),
  );

  const isSetupMode = status?.vaultInitialized !== true;
  const usedToday = status?.usedToday ?? 0;
  const dailyLimit = status?.dailyLimit ?? 0;
  const quotaPercent =
    dailyLimit > 0 ? Math.min(100, Math.round((usedToday / dailyLimit) * 100)) : 0;

  const modeLabel = (() => {
    if (session.mode === 'family_proxy') {
      return session.isAdminVerified
        ? t('vault.status.modeAdmin')
        : t('vault.status.modeMember');
    }
    if (session.mode === 'friend_byok') {
      return t('vault.status.modeByok');
    }
    return t('vault.status.modeUnauth');
  })();

  const modeBadgeClass = (() => {
    if (session.mode === 'family_proxy') {
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    }
    if (session.mode === 'friend_byok') {
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
    }
    return 'bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300';
  })();

  const backupStatus = (() => {
    if (!lastBackupAt) {
      return {
        kind: 'never' as const,
        text: t('vault.backup.statusNever'),
      };
    }

    const parsedTime = Date.parse(lastBackupAt);
    const formattedDate = (() => {
      try {
        return new Date(parsedTime).toLocaleDateString(
          locale === 'pl' ? 'pl-PL' : 'de-DE',
          { day: '2-digit', month: '2-digit', year: 'numeric' },
        );
      } catch {
        return lastBackupAt.slice(0, 10);
      }
    })();

    const isOverdue = Date.now() - parsedTime > THIRTY_DAYS_MS;
    if (isOverdue) {
      return {
        kind: 'overdue' as const,
        text: `${t('vault.backup.statusOverdue')} ${formattedDate}`,
      };
    }

    return {
      kind: 'recent' as const,
      text: `${t('vault.backup.statusRecent')} ${formattedDate}`,
    };
  })();

  const handleRefresh = async () => {
    triggerHaptic('light');
    setIsRefreshing(true);
    try {
      await refreshStatus();
    } finally {
      setIsRefreshing(false);
    }
  };

  const handlePinSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPinError(null);

    const trimmedPin = pin.trim();
    if (!/^[0-9]{6,12}$/.test(trimmedPin)) {
      setPinError(t('vault.pin.errFormat'));
      return;
    }

    setPinSubmitting(true);
    try {
      const res = await verifyAdminPin(
        trimmedPin,
        isSetupMode ? householdName : undefined,
      );
      if (res.ok) {
        triggerHaptic('success');
        setPin('');
        setHouseholdName('');
      } else if (res.code === 'INVALID_PIN_FORMAT') {
        setPinError(t('vault.pin.errFormat'));
      } else if (res.code === 'PIN_LOCKED') {
        setPinError(t('vault.pin.errLocked'));
      } else if (res.code === 'INVALID_PIN') {
        setPinError(`${t('vault.pin.errInvalid')} ${res.remainingAttempts ?? 0}`);
      } else {
        setPinError(t('vault.pin.errNetwork'));
      }
    } catch {
      setPinError(t('vault.pin.errNetwork'));
    } finally {
      setPinSubmitting(false);
    }
  };

  const handleGenerateInvite = async () => {
    setInviteError(null);
    setInviteLoading(true);
    try {
      const res = await createInvite(48);
      if (res.ok) {
        triggerHaptic('success');
        setInviteUrl(buildInviteUrl(res.token));
        setCopied(false);
      } else {
        setInviteError(t('vault.invite.errAdmin'));
      }
    } catch {
      setInviteError(t('vault.invite.errAdmin'));
    } finally {
      setInviteLoading(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!inviteUrl) {
      return;
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      triggerHaptic('light');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard-Zugriff in älteren WebViews ignorieren
    }
  };

  const handleSaveByok = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setByokError(null);

    if (!isValidGoogleAiKeyFormat(byokInput)) {
      setByokError(t('vault.byok.errFormat'));
      return;
    }

    setByokSubmitting(true);
    try {
      await saveFriendByokKey(byokInput);
      triggerHaptic('success');
      setByokInput('');
    } catch {
      setByokError(t('vault.byok.errFormat'));
    } finally {
      setByokSubmitting(false);
    }
  };

  const handleClearByok = async () => {
    triggerHaptic('medium');
    setByokSubmitting(true);
    try {
      await clearFriendByokKey();
    } finally {
      setByokSubmitting(false);
    }
  };

  const handleTestAi = async () => {
    triggerHaptic('light');
    setAiTesting(true);
    setAiError(null);
    setAiResult(null);

    try {
      const result = await testAiConnection(locale);
      setAiResult(result);
      triggerHaptic('success');
      await refreshStatus();
    } catch (err) {
      if (err instanceof GeminiRouterError) {
        if (err.code === 'UNAUTHENTICATED') {
          setAiError(t('vault.ai.errUnauth'));
        } else if (err.code === 'DAILY_QUOTA_EXCEEDED') {
          setAiError(t('vault.ai.errQuota'));
        } else if (err.code === 'RATE_LIMITED') {
          setAiError(t('vault.ai.errRate'));
        } else {
          setAiError(t('vault.ai.errGeneric'));
        }
      } else {
        setAiError(t('vault.ai.errGeneric'));
      }
    } finally {
      setAiTesting(false);
    }
  };

  const handleBackup = (format: 'json' | 'csv') => {
    triggerHaptic('light');
    downloadHouseholdBackup(format, status, session.mode, locale);
    const nowIso = new Date().toISOString();
    writeLastBackupAt(nowIso);
    setLastBackupAt(nowIso);
  };

  return (
    <section className="space-y-4">
      {/* 1. Connection & Quota Status Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('vault.status.title')}</span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight">{t('vault.title')}</h1>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              {t('vault.subtitle')}
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={isRefreshing || isLoading}
            aria-label={t('vault.status.refresh')}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 text-zinc-700 transition active:scale-95 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
          >
            <RefreshCw
              className={`h-4 w-4 ${isRefreshing || isLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${modeBadgeClass}`}>
            {modeLabel}
          </span>

          {session.mode === 'family_proxy' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t('vault.status.devices')}: {status?.memberCount ?? 1}
              </span>
            </span>
          )}
        </div>

        {session.mode === 'family_proxy' && (
          <div className="mt-4 space-y-2 rounded-2xl bg-zinc-50 p-3.5 dark:bg-zinc-800/60">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-600 dark:text-zinc-300">
                {t('vault.status.household')}:{' '}
                <strong className="font-semibold text-zinc-900 dark:text-zinc-100">
                  {status?.householdName || t('vault.status.defaultHousehold')}
                </strong>
              </span>
              <span className="font-semibold text-zinc-700 dark:text-zinc-200">
                {usedToday} / {dailyLimit}
              </span>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                <span>{t('vault.status.quota')}</span>
                <span>{quotaPercent}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                <div
                  className={`h-full rounded-full transition-all ${
                    quotaPercent >= 90 ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${quotaPercent}%` }}
                />
              </div>
            </div>
          </div>
        )}

        <p className="mt-4 rounded-2xl bg-zinc-100 px-3.5 py-2.5 text-xs text-zinc-600 dark:bg-zinc-800/80 dark:text-zinc-300">
          {t('security.zeroLeakNote')}
        </p>
      </div>

      {/* 2. Admin PIN Setup / Unlock Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              <Lock className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-base font-semibold tracking-tight">
                {isSetupMode ? t('vault.pin.setupTitle') : t('vault.pin.unlockTitle')}
              </h2>
            </div>
          </div>

          {session.isAdminVerified && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('vault.pin.verifiedBadge')}</span>
            </span>
          )}
        </div>

        {!session.isAdminVerified && (
          <form onSubmit={(e) => void handlePinSubmit(e)} className="mt-3 space-y-3">
            <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              {isSetupMode ? t('vault.pin.setupHint') : t('vault.pin.unlockHint')}
            </p>

            {isSetupMode && (
              <label className="block space-y-1">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  {t('vault.pin.householdLabel')}
                </span>
                <input
                  type="text"
                  value={householdName}
                  onChange={(e) => setHouseholdName(e.target.value)}
                  placeholder={t('vault.pin.householdPlaceholder')}
                  className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
                />
              </label>
            )}

            <label className="block space-y-1">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                {t('vault.pin.inputLabel')}
              </span>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                maxLength={12}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder={t('vault.pin.inputPlaceholder')}
                className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base tracking-widest text-zinc-950 outline-none focus:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
              />
            </label>

            {pinError && (
              <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
                {pinError}
              </p>
            )}

            <button
              type="submit"
              disabled={pinSubmitting}
              className="w-full rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
            >
              {isSetupMode ? t('vault.pin.submitSetup') : t('vault.pin.submitUnlock')}
            </button>
          </form>
        )}
      </div>

      {/* 3. WhatsApp Family Invite Card (Admin only) */}
      {session.isAdminVerified && (
        <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <Share2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold tracking-tight">
              {t('vault.invite.title')}
            </h2>
          </div>

          <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
            {t('vault.invite.hint')}
          </p>

          <button
            type="button"
            onClick={() => void handleGenerateInvite()}
            disabled={inviteLoading}
            className="mt-3 w-full rounded-2xl bg-zinc-900 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {t('vault.invite.generate')}
          </button>

          {inviteError && (
            <p className="mt-3 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
              {inviteError}
            </p>
          )}

          {inviteUrl && (
            <div className="mt-3 space-y-2.5 rounded-2xl bg-zinc-50 p-3.5 dark:bg-zinc-800/70">
              <input
                type="text"
                readOnly
                value={inviteUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-base text-zinc-700 outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              />

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyInvite()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>{copied ? t('vault.invite.copied') : t('vault.invite.copy')}</span>
                </button>

                <a
                  href={buildWhatsAppShareUrl(inviteUrl, locale)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white transition active:scale-95"
                >
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('vault.invite.whatsapp')}</span>
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. Guest Mode (BYOK) Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <KeyRound className="h-4 w-4" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold tracking-tight">{t('vault.byok.title')}</h2>
          </div>

          {session.mode === 'friend_byok' && (
            <span className="rounded-full bg-sky-500/15 px-2.5 py-1 text-xs font-semibold text-sky-700 dark:text-sky-300">
              {t('vault.byok.activeBadge')}
            </span>
          )}
        </div>

        <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          {t('vault.byok.hint')}
        </p>

        <form onSubmit={(e) => void handleSaveByok(e)} className="mt-3 space-y-2.5">
          <input
            type="password"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={byokInput}
            onChange={(e) => setByokInput(e.target.value)}
            placeholder={t('vault.byok.placeholder')}
            className="w-full rounded-2xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-base text-zinc-950 outline-none focus:border-sky-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
          />

          {byokError && (
            <p className="rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
              {byokError}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={byokSubmitting}
              className="flex-1 rounded-2xl bg-sky-600 px-4 py-2.5 text-xs font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
            >
              {t('vault.byok.save')}
            </button>

            {session.mode === 'friend_byok' && (
              <button
                type="button"
                onClick={() => void handleClearByok()}
                disabled={byokSubmitting}
                className="inline-flex items-center gap-1.5 rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 transition active:scale-95 disabled:opacity-60 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('vault.byok.clear')}</span>
              </button>
            )}
          </div>
        </form>
      </div>

      {/* 5. Live AI Connection Test & 1-Tap Backup Card */}
      <div className="rounded-3xl border border-zinc-200/80 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/70">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-base font-semibold tracking-tight">{t('vault.ai.title')}</h2>
        </div>

        <button
          type="button"
          onClick={() => void handleTestAi()}
          disabled={aiTesting}
          className="mt-3 w-full rounded-2xl bg-emerald-600 px-4 py-3 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
        >
          {aiTesting ? t('vault.ai.testing') : t('vault.ai.testButton')}
        </button>

        {aiError && (
          <p className="mt-3 rounded-xl bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400">
            {aiError}
          </p>
        )}

        {aiResult && (
          <div className="mt-3 space-y-1.5 rounded-2xl bg-emerald-500/10 p-3.5 text-xs text-emerald-900 dark:text-emerald-200">
            <p className="leading-relaxed font-medium">{aiResult.text}</p>
            <p className="text-[11px] opacity-80">
              {t('vault.ai.routeLabel')}: {aiResult.route} ({aiResult.model})
            </p>
          </div>
        )}

        <div className="mt-5 border-t border-zinc-200/70 pt-4 dark:border-zinc-800">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Download className="h-4 w-4 text-zinc-500" aria-hidden="true" />
            <span>{t('vault.backup.title')}</span>
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            {t('vault.backup.hint')}
          </p>

          <div
            className={[
              'mt-3 flex items-center gap-2 rounded-2xl px-3 py-2 text-xs font-medium',
              backupStatus.kind === 'recent'
                ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                : 'bg-amber-500/15 text-amber-800 dark:text-amber-200',
            ].join(' ')}
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{backupStatus.text}</span>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleBackup('json')}
              className="rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            >
              {t('vault.backup.json')}
            </button>
            <button
              type="button"
              onClick={() => handleBackup('csv')}
              className="rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-semibold text-zinc-800 transition active:scale-95 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            >
              {t('vault.backup.csv')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}