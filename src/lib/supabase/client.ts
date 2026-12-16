import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

export const SUPABASE_URL: string =
  import.meta.env.VITE_SUPABASE_URL || ('https://' + 'pzinodmuagykvffvufti.supabase.co');

export const SUPABASE_PUBLISHABLE_KEY: string =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_6_u2LY6e4OIYNYAfJhIlpg_eKl47acv';

const memoryFallback = new Map<string, string>();

const safeSafariStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return memoryFallback.get(key) ?? null;
    }
  },
  setItem(key: string, value: string): void {
    memoryFallback.set(key, value);
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Fallback in memoryFallback bei iOS Safari Private Mode / Quota-Limit
    }
  },
  removeItem(key: string): void {
    memoryFallback.delete(key);
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Speicherfehler still ignorieren
    }
  },
};

export const supabase: SupabaseClient = createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      storage: safeSafariStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    },
  },
);

let pendingSessionPromise: Promise<Session> | null = null;

export async function ensureAnonymousSession(): Promise<Session> {
  if (pendingSessionPromise) {
    return pendingSessionPromise;
  }

  pendingSessionPromise = (async (): Promise<Session> => {
    const { data: currentData, error: currentError } = await supabase.auth.getSession();
    if (!currentError && currentData.session) {
      return currentData.session;
    }

    const { data: anonData, error: anonError } = await supabase.auth.signInAnonymously();
    if (anonError || !anonData.session) {
      throw new Error(anonError?.message ?? 'Anonymous Supabase session failed');
    }

    return anonData.session;
  })();

  try {
    return await pendingSessionPromise;
  } finally {
    pendingSessionPromise = null;
  }
}