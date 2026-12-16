import type { Locale } from '../../i18n/dictionaries';
import { ensureAnonymousSession, supabase } from '../supabase/client';
import type {
  HouseholdStatusResponse,
  InviteCreateRpcResponse,
  InviteRedeemRpcResponse,
  PinRpcResponse,
} from './authTypes';

export async function verifyOrBootstrapAdminPin(
  pin: string,
  householdName?: string,
): Promise<PinRpcResponse> {
  await ensureAnonymousSession();

  const trimmedName = householdName?.trim();
  const { data, error } = await supabase.rpc('bootstrap_or_verify_admin_pin', {
    p_pin: pin,
    ...(trimmedName ? { p_household_name: trimmedName } : {}),
  });

  if (error || !data) {
    throw new Error(error?.message ?? 'Admin PIN RPC failed');
  }

  return data as PinRpcResponse;
}

export async function createFamilyInviteToken(
  ttlHours = 48,
): Promise<InviteCreateRpcResponse> {
  await ensureAnonymousSession();

  const { data, error } = await supabase.rpc('create_family_invite', {
    p_ttl_hours: ttlHours,
  });

  if (error || !data) {
    throw new Error(error?.message ?? 'Create family invite RPC failed');
  }

  return data as InviteCreateRpcResponse;
}

export async function redeemFamilyInviteToken(
  token: string,
  displayName?: string,
): Promise<InviteRedeemRpcResponse> {
  await ensureAnonymousSession();

  const trimmedDisplay = displayName?.trim();
  const { data, error } = await supabase.rpc('redeem_family_invite', {
    p_token: token,
    ...(trimmedDisplay ? { p_display_name: trimmedDisplay } : {}),
  });

  if (error || !data) {
    throw new Error(error?.message ?? 'Redeem family invite RPC failed');
  }

  return data as InviteRedeemRpcResponse;
}

export async function fetchHouseholdStatus(): Promise<HouseholdStatusResponse> {
  try {
    await ensureAnonymousSession();

    const { data, error } = await supabase.rpc('get_my_household_status');
    if (error || !data) {
      return { authenticated: false, vaultInitialized: false };
    }

    return data as HouseholdStatusResponse;
  } catch {
    return { authenticated: false, vaultInitialized: false };
  }
}

export function buildInviteUrl(token: string): string {
  return `${window.location.origin}${window.location.pathname}#/?invite=${encodeURIComponent(token)}`;
}

export function buildWhatsAppShareUrl(inviteUrl: string, locale: Locale): string {
  const message =
    locale === 'pl'
      ? `Dołącz do naszego gospodarstwa DomIQ:\n${inviteUrl}`
      : `Tritt unserem DomIQ-Haushalt bei:\n${inviteUrl}`;

  return 'https://' + 'api.whatsapp.com/send?text=' + encodeURIComponent(message);
}

const EXCLUDED_KEY_FRAGMENTS = ['key', 'token', 'pin', 'secret', 'auth', 'password'] as const;

function collectSafePreferences(): Record<string, string> {
  const prefs: Record<string, string> = {};
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const storageKey = window.localStorage.key(i);
      if (!storageKey || !storageKey.startsWith('domiq:')) {
        continue;
      }

      const lower = storageKey.toLowerCase();
      const isSensitive = EXCLUDED_KEY_FRAGMENTS.some((fragment) => lower.includes(fragment));
      if (isSensitive) {
        continue;
      }

      const value = window.localStorage.getItem(storageKey);
      if (value !== null) {
        prefs[storageKey] = value;
      }
    }
  } catch {
    // Fallback bei restriktivem Safari Private Mode
  }
  return prefs;
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadHouseholdBackup(
  format: 'json' | 'csv',
  status: HouseholdStatusResponse | null,
  mode: string,
  locale: Locale,
): void {
  const exportedAt = new Date().toISOString();
  const dateSlug = exportedAt.slice(0, 10);
  const preferences = collectSafePreferences();

  const householdMeta = {
    authenticated: status?.authenticated ?? false,
    bound: status?.bound ?? false,
    vaultInitialized: status?.vaultInitialized ?? false,
    householdId: status?.householdId ?? null,
    householdName: status?.householdName ?? null,
    role: status?.role ?? null,
    memberCount: status?.memberCount ?? null,
    dailyLimit: status?.dailyLimit ?? null,
    usedToday: status?.usedToday ?? null,
  };

  if (format === 'json') {
    const payload = {
      app: 'DomIQ',
      exportedAt,
      locale,
      authMode: mode,
      household: householdMeta,
      preferences,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    triggerBlobDownload(blob, `domiq-backup-${dateSlug}.json`);
    return;
  }

  const rows: Array<[string, string, string]> = [
    ['meta', 'app', 'DomIQ'],
    ['meta', 'exportedAt', exportedAt],
    ['meta', 'locale', locale],
    ['meta', 'authMode', mode],
    ['household', 'authenticated', String(householdMeta.authenticated)],
    ['household', 'bound', String(householdMeta.bound)],
    ['household', 'vaultInitialized', String(householdMeta.vaultInitialized)],
    ['household', 'householdId', householdMeta.householdId ?? ''],
    ['household', 'householdName', householdMeta.householdName ?? ''],
    ['household', 'role', householdMeta.role ?? ''],
    ['household', 'memberCount', householdMeta.memberCount !== null ? String(householdMeta.memberCount) : ''],
    ['household', 'dailyLimit', householdMeta.dailyLimit !== null ? String(householdMeta.dailyLimit) : ''],
    ['household', 'usedToday', householdMeta.usedToday !== null ? String(householdMeta.usedToday) : ''],
    ...Object.entries(preferences).map(([key, val]): [string, string, string] => [
      'preference',
      key,
      val,
    ]),
  ];

  const csvLines = [
    'Section,Key,Value',
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];

  const csvContent = `\uFEFF${csvLines.join('\r\n')}`;
  const blob = new Blob([csvContent], {
    type: 'text/csv;charset=utf-8',
  });
  triggerBlobDownload(blob, `domiq-backup-${dateSlug}.csv`);
}