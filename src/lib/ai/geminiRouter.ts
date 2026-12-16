import type { Locale } from '../../i18n/dictionaries';
import type {
  AiExecutionRoute,
  AiModuleTarget,
  GeminiModel,
} from '../security/authTypes';
import { loadByokApiKey } from '../security/byokVault';
import { fetchHouseholdStatus } from '../security/householdService';
import {
  ensureAnonymousSession,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_URL,
} from '../supabase/client';

export interface GeminiInlineDataPart {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

export interface GeminiTextPart {
  text: string;
}

export type GeminiPart = GeminiTextPart | GeminiInlineDataPart;

export interface GeminiContent {
  role?: 'user' | 'model';
  parts: GeminiPart[];
}

export interface GeminiRequestOptions {
  module: AiModuleTarget;
  model?: GeminiModel;
  locale: Locale;
  contents: GeminiContent[];
  systemInstruction?: string;
  generationConfig?: Record<string, unknown>;
}

export type GeminiRouterErrorCode =
  | 'UNAUTHENTICATED'
  | 'DAILY_QUOTA_EXCEEDED'
  | 'RATE_LIMITED'
  | 'EMPTY_RESPONSE'
  | 'UPSTREAM_ERROR'
  | 'NETWORK_ERROR';

export class GeminiRouterError extends Error {
  readonly code: GeminiRouterErrorCode;
  readonly status?: number;

  constructor(code: GeminiRouterErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'GeminiRouterError';
    this.code = code;
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export interface GeminiRouterResult {
  text: string;
  model: GeminiModel;
  route: AiExecutionRoute;
  usedToday?: number;
  dailyLimit?: number;
}

interface GeminiApiPayload {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
}

interface GeminiProxyPayload {
  ok?: boolean;
  code?: string;
  model?: GeminiModel;
  usedToday?: number;
  dailyLimit?: number;
  result?: GeminiApiPayload;
}

const DEFAULT_MODEL: GeminiModel = 'gemini-3.8-flash';
const RETRY_DELAYS_MS = [1200, 2600] as const;

let fifoQueue: Promise<unknown> = Promise.resolve();

function enqueueSerialized<T>(task: () => Promise<T>): Promise<T> {
  const next = fifoQueue.then(task, task);
  fifoQueue = next.catch(() => undefined);
  return next;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function buildSystemInstruction(
  locale: Locale,
  customInstruction?: string,
): { parts: [{ text: string }] } {
  const localeRule =
    locale === 'pl'
      ? 'Odpowiadaj precyzyjnie, jasno i naturalnie po polsku.'
      : 'Antworte präzise, klar und natürlich auf Deutsch.';

  const trimmed = customInstruction?.trim();
  const combined = trimmed ? `${localeRule}\n\n${trimmed}` : localeRule;

  return {
    parts: [{ text: combined }],
  };
}

function extractTextFromPayload(payload: GeminiApiPayload | undefined): string {
  const firstCandidate = payload?.candidates?.[0];
  const parts = firstCandidate?.content?.parts ?? [];
  const text = parts
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw new GeminiRouterError('EMPTY_RESPONSE', 'Gemini returned an empty response');
  }

  return text;
}

async function executeViaFamilyProxy(
  opts: GeminiRequestOptions,
  model: GeminiModel,
  systemInstruction: { parts: [{ text: string }] },
): Promise<GeminiRouterResult> {
  const session = await ensureAnonymousSession();
  const endpoint = `${SUPABASE_URL}/functions/v1/gemini-proxy`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: SUPABASE_PUBLISHABLE_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        module: opts.module,
        model,
        contents: opts.contents,
        systemInstruction,
        ...(opts.generationConfig ? { generationConfig: opts.generationConfig } : {}),
      }),
    });
  } catch (err) {
    throw new GeminiRouterError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Network error contacting gemini-proxy',
    );
  }

  let payload: GeminiProxyPayload = {};
  try {
    payload = (await response.json()) as GeminiProxyPayload;
  } catch {
    // Leerer oder nicht-JSON Body wird unten über Status abgefangen
  }

  if (payload.code === 'DAILY_QUOTA_EXCEEDED') {
    throw new GeminiRouterError(
      'DAILY_QUOTA_EXCEEDED',
      'Daily household quota exceeded',
      response.status,
    );
  }

  if (response.status === 429) {
    throw new GeminiRouterError('RATE_LIMITED', 'Rate limited by proxy', 429);
  }

  if (!response.ok || payload.ok === false) {
    throw new GeminiRouterError(
      'UPSTREAM_ERROR',
      payload.code ?? `Proxy HTTP ${response.status}`,
      response.status,
    );
  }

  const text = extractTextFromPayload(payload.result);
  return {
    text,
    model: payload.model ?? model,
    route: 'supabase-edge-proxy',
    ...(payload.usedToday !== undefined ? { usedToday: payload.usedToday } : {}),
    ...(payload.dailyLimit !== undefined ? { dailyLimit: payload.dailyLimit } : {}),
  };
}

async function executeViaDirectByok(
  opts: GeminiRequestOptions,
  model: GeminiModel,
  systemInstruction: { parts: [{ text: string }] },
  byokKey: string,
): Promise<GeminiRouterResult> {
  const endpoint =
    'https://' +
    'generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) +
    ':generateContent';

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': byokKey,
      },
      body: JSON.stringify({
        contents: opts.contents,
        systemInstruction,
        ...(opts.generationConfig ? { generationConfig: opts.generationConfig } : {}),
      }),
    });
  } catch (err) {
    throw new GeminiRouterError(
      'NETWORK_ERROR',
      err instanceof Error ? err.message : 'Network error contacting Gemini API',
    );
  }

  if (response.status === 429) {
    throw new GeminiRouterError('RATE_LIMITED', 'Rate limited by Gemini API', 429);
  }

  if (!response.ok) {
    throw new GeminiRouterError(
      'UPSTREAM_ERROR',
      `Gemini API HTTP ${response.status}`,
      response.status,
    );
  }

  let payload: GeminiApiPayload;
  try {
    payload = (await response.json()) as GeminiApiPayload;
  } catch {
    throw new GeminiRouterError('EMPTY_RESPONSE', 'Invalid JSON from Gemini API');
  }

  const text = extractTextFromPayload(payload);
  return {
    text,
    model,
    route: 'direct-byok',
  };
}

async function runWithBackoff(fn: () => Promise<GeminiRouterResult>): Promise<GeminiRouterResult> {
  let attempt = 0;

  while (true) {
    try {
      return await fn();
    } catch (err) {
      const isRetryable =
        err instanceof GeminiRouterError &&
        err.code === 'RATE_LIMITED' &&
        attempt < RETRY_DELAYS_MS.length;

      if (!isRetryable) {
        throw err;
      }

      const delay = RETRY_DELAYS_MS[attempt] ?? 2600;
      attempt += 1;
      await sleep(delay);
    }
  }
}

export async function routeGeminiRequest(
  opts: GeminiRequestOptions,
): Promise<GeminiRouterResult> {
  return enqueueSerialized(async () => {
    const model = opts.model ?? DEFAULT_MODEL;
    const systemInstruction = buildSystemInstruction(opts.locale, opts.systemInstruction);

    const status = await fetchHouseholdStatus();
    if (status.bound === true && status.householdId) {
      return runWithBackoff(() =>
        executeViaFamilyProxy(opts, model, systemInstruction),
      );
    }

    const byokKey = await loadByokApiKey();
    if (byokKey) {
      return runWithBackoff(() =>
        executeViaDirectByok(opts, model, systemInstruction, byokKey),
      );
    }

    throw new GeminiRouterError(
      'UNAUTHENTICATED',
      'No active family household or BYOK API key configured',
    );
  });
}

export async function testAiConnection(locale: Locale): Promise<GeminiRouterResult> {
  const prompt =
    locale === 'pl'
      ? 'Potwierdź jednym krótkim zdaniem, że asystent DomIQ działa poprawnie.'
      : 'Bestätige in einem kurzen Satz, dass DomIQ einsatzbereit ist.';

  return routeGeminiRequest({
    module: 'vault',
    model: 'gemini-3.8-flash',
    locale,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      maxOutputTokens: 80,
    },
  });
}