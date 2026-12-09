export type AuthMode = 'family_proxy' | 'friend_byok' | 'unauthenticated';

export type AiExecutionRoute = 'supabase-edge-proxy' | 'direct-byok';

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
