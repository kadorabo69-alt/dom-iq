export type AuthMode = 'family_proxy' | 'friend_byok' | 'unauthenticated';

export type AiExecutionRoute = 'supabase-edge-proxy' | 'direct-byok';

export type HouseholdRole = 'admin' | 'member';

export type AiModuleTarget = 'diagnostics' | 'receipts' | 'inventory' | 'vault';

export type GeminiModel =
  | 'gemini-3.8-flash'
  | 'gemini-4-hydrogen'
  | 'gemini-3.5-flash-lite';

export interface HouseholdSession {
  mode: AuthMode;
  householdId: string | null;
  isAdminVerified: boolean;
  aiRoute: AiExecutionRoute | null;
}

export interface FamilyInvitePayload {
  token: string;
  expiresAt: string;
}

export interface AdminPinVerificationResult {
  verified: boolean;
  retryAfterSeconds?: number;
}

export type PinErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_PIN_FORMAT'
  | 'PIN_LOCKED'
  | 'INVALID_PIN';

export type PinRpcResponse =
  | {
      ok: true;
      bootstrapped: boolean;
      householdId: string;
      role: 'admin';
    }
  | {
      ok: false;
      code: PinErrorCode;
      lockedUntil?: string;
      remainingAttempts?: number;
    };

export type InviteCreateRpcResponse =
  | {
      ok: true;
      token: string;
      householdId: string;
      expiresAt: string;
    }
  | {
      ok: false;
      code: 'AUTH_REQUIRED' | 'ADMIN_ONLY';
    };

export type InviteRedeemErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_TOKEN'
  | 'TOKEN_NOT_FOUND'
  | 'TOKEN_ALREADY_USED'
  | 'TOKEN_EXPIRED';

export type InviteRedeemRpcResponse =
  | {
      ok: true;
      householdId: string;
      role: 'member';
    }
  | {
      ok: false;
      code: InviteRedeemErrorCode;
    };

export interface HouseholdStatusResponse {
  authenticated: boolean;
  bound?: boolean;
  vaultInitialized: boolean;
  householdId?: string;
  householdName?: string;
  role?: HouseholdRole;
  memberCount?: number;
  dailyLimit?: number;
  usedToday?: number;
}