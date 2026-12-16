import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type {
  HouseholdSession,
  HouseholdStatusResponse,
  InviteCreateRpcResponse,
  InviteRedeemRpcResponse,
  PinRpcResponse,
} from '../lib/security/authTypes';
import {
  clearByokApiKey,
  hasByokApiKey,
  saveByokApiKey,
} from '../lib/security/byokVault';
import {
  createFamilyInviteToken,
  fetchHouseholdStatus,
  redeemFamilyInviteToken,
  verifyOrBootstrapAdminPin,
} from '../lib/security/householdService';

export interface InviteBannerState {
  type: 'success' | 'error';
  code?: string;
}

export interface AuthContextValue {
  session: HouseholdSession;
  status: HouseholdStatusResponse | null;
  isLoading: boolean;
  inviteBanner: InviteBannerState | null;
  dismissInviteBanner: () => void;
  refreshStatus: () => Promise<void>;
  verifyAdminPin: (pin: string, householdName?: string) => Promise<PinRpcResponse>;
  createInvite: (ttlHours?: number) => Promise<InviteCreateRpcResponse>;
  saveFriendByokKey: (apiKey: string) => Promise<void>;
  clearFriendByokKey: () => Promise<void>;
}

const DEFAULT_SESSION: HouseholdSession = {
  mode: 'unauthenticated',
  householdId: null,
  isAdminVerified: false,
  aiRoute: null,
};

const AuthContext = createContext<AuthContextValue | null>(null);

const redeemedTokenPromises = new Map<string, Promise<InviteRedeemRpcResponse>>();

function extractInviteTokenFromUrl(): string | null {
  const fromSearch = new URLSearchParams(window.location.search).get('invite');
  if (fromSearch && fromSearch.trim().length > 0) {
    return fromSearch.trim();
  }

  const hash = window.location.hash;
  const queryIndex = hash.indexOf('?');
  if (queryIndex !== -1) {
    const hashQuery = hash.slice(queryIndex + 1);
    const fromHash = new URLSearchParams(hashQuery).get('invite');
    if (fromHash && fromHash.trim().length > 0) {
      return fromHash.trim();
    }
  }

  return null;
}

function clearInviteParamFromUrl(): void {
  const searchParams = new URLSearchParams(window.location.search);
  searchParams.delete('invite');
  const nextSearch = searchParams.toString();
  const searchPart = nextSearch ? `?${nextSearch}` : '';

  let nextHash = window.location.hash;
  const queryIndex = nextHash.indexOf('?');
  if (queryIndex !== -1) {
    const hashPath = nextHash.slice(0, queryIndex);
    const hashParams = new URLSearchParams(nextHash.slice(queryIndex + 1));
    hashParams.delete('invite');
    const remainingQuery = hashParams.toString();
    nextHash = remainingQuery ? `${hashPath}?${remainingQuery}` : hashPath;
  }

  const cleanUrl = `${window.location.pathname}${searchPart}${nextHash}`;
  window.history.replaceState(null, '', cleanUrl);
}

function redeemOnce(token: string): Promise<InviteRedeemRpcResponse> {
  const existing = redeemedTokenPromises.get(token);
  if (existing) {
    return existing;
  }

  const request = redeemFamilyInviteToken(token);
  redeemedTokenPromises.set(token, request);
  return request;
}

function resolveSession(
  status: HouseholdStatusResponse | null,
  hasByok: boolean,
): HouseholdSession {
  if (status?.bound === true && status.householdId) {
    return {
      mode: 'family_proxy',
      householdId: status.householdId,
      isAdminVerified: status.role === 'admin',
      aiRoute: 'supabase-edge-proxy',
    };
  }

  if (hasByok) {
    return {
      mode: 'friend_byok',
      householdId: null,
      isAdminVerified: false,
      aiRoute: 'direct-byok',
    };
  }

  return DEFAULT_SESSION;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<HouseholdStatusResponse | null>(null);
  const [session, setSession] = useState<HouseholdSession>(DEFAULT_SESSION);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [inviteBanner, setInviteBanner] = useState<InviteBannerState | null>(null);

  const refreshStatus = useCallback(async () => {
    const [nextStatus, hasByok] = await Promise.all([
      fetchHouseholdStatus(),
      hasByokApiKey(),
    ]);
    setStatus(nextStatus);
    setSession(resolveSession(nextStatus, hasByok));
  }, []);

  useEffect(() => {
    let active = true;

    async function bootstrap() {
      try {
        const inviteToken = extractInviteTokenFromUrl();
        if (inviteToken) {
          try {
            const redeemResult = await redeemOnce(inviteToken);
            if (active) {
              setInviteBanner(
                redeemResult.ok
                  ? { type: 'success' }
                  : { type: 'error', code: redeemResult.code },
              );
            }
          } catch {
            if (active) {
              setInviteBanner({ type: 'error', code: 'NETWORK_ERROR' });
            }
          } finally {
            clearInviteParamFromUrl();
          }
        }

        const [nextStatus, hasByok] = await Promise.all([
          fetchHouseholdStatus(),
          hasByokApiKey(),
        ]);

        if (active) {
          setStatus(nextStatus);
          setSession(resolveSession(nextStatus, hasByok));
        }
      } finally {
        if (active) {
          setIsLoading(false);
        }
      }
    }

    void bootstrap();

    return () => {
      active = false;
    };
  }, []);

  const dismissInviteBanner = useCallback(() => {
    setInviteBanner(null);
  }, []);

  const verifyAdminPin = useCallback(
    async (pin: string, householdName?: string): Promise<PinRpcResponse> => {
      const result = await verifyOrBootstrapAdminPin(pin, householdName);
      if (result.ok) {
        await refreshStatus();
      }
      return result;
    },
    [refreshStatus],
  );

  const createInvite = useCallback(
    async (ttlHours = 48): Promise<InviteCreateRpcResponse> => {
      return createFamilyInviteToken(ttlHours);
    },
    [],
  );

  const saveFriendByokKey = useCallback(
    async (apiKey: string): Promise<void> => {
      await saveByokApiKey(apiKey);
      await refreshStatus();
    },
    [refreshStatus],
  );

  const clearFriendByokKey = useCallback(async (): Promise<void> => {
    await clearByokApiKey();
    await refreshStatus();
  }, [refreshStatus]);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      status,
      isLoading,
      inviteBanner,
      dismissInviteBanner,
      refreshStatus,
      verifyAdminPin,
      createInvite,
      saveFriendByokKey,
      clearFriendByokKey,
    }),
    [
      session,
      status,
      isLoading,
      inviteBanner,
      dismissInviteBanner,
      refreshStatus,
      verifyAdminPin,
      createInvite,
      saveFriendByokKey,
      clearFriendByokKey,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}