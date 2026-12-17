import type { Locale } from '../../i18n/dictionaries';
import {
  parseJsonFromAi,
  routeGeminiRequest,
  type GeminiContent,
  type GeminiPart,
} from '../../lib/ai/geminiRouter';
import type { CompressedImageResult } from '../../lib/media/imageCompressor';
import type { AiExecutionRoute, GeminiModel } from '../../lib/security/authTypes';

export type DiagnosisCategory = 'plant' | 'diy';
export type DiagnosisConfidence = 'high' | 'medium' | 'low';
export type DiagnosisUrgency = 'low' | 'medium' | 'critical';

export interface DiagnosisStep {
  stepNumber: number;
  title: string;
  detail: string;
}

export interface ShoppingListItem {
  item: string;
  quantity: string;
  purpose: string;
}

export interface DiagnosisResult {
  category: DiagnosisCategory;
  title: string;
  confidence: DiagnosisConfidence;
  urgency: DiagnosisUrgency;
  safetyWarning: string | null;
  summary: string;
  steps: DiagnosisStep[];
  shoppingList: ShoppingListItem[];
  followUpQuestions: string[];
}

export interface DiagnosisQaTurn {
  question: string;
  answer: string;
  createdAt: string;
}

export interface SavedDiagnosisEntry {
  id: string;
  createdAt: string;
  locale: Locale;
  userNote: string;
  hadPhoto: boolean;
  result: DiagnosisResult;
  checkedSteps: number[];
  checkedShopping: number[];
  qaThread: DiagnosisQaTurn[];
}

const HISTORY_STORAGE_KEY = 'domiq:diagnostics:history';
const MAX_HISTORY_ENTRIES = 10;

interface RawDiagnosisPayload {
  category?: unknown;
  title?: unknown;
  confidence?: unknown;
  urgency?: unknown;
  safetyWarning?: unknown;
  summary?: unknown;
  steps?: unknown;
  shoppingList?: unknown;
  followUpQuestions?: unknown;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isDataImageString(value: string): boolean {
  return value.startsWith('data:image/');
}

function normalizeDiagnosisResult(
  raw: RawDiagnosisPayload,
  locale: Locale,
): DiagnosisResult {
  const category: DiagnosisCategory = raw.category === 'plant' ? 'plant' : 'diy';

  const confidence: DiagnosisConfidence =
    raw.confidence === 'high' || raw.confidence === 'low' ? raw.confidence : 'medium';

  const urgency: DiagnosisUrgency =
    raw.urgency === 'low' || raw.urgency === 'critical' ? raw.urgency : 'medium';

  const defaultTitle = locale === 'pl' ? 'Diagnoza DomIQ' : 'DomIQ Diagnose';
  const title = asTrimmedString(raw.title) || defaultTitle;

  const warningText = asTrimmedString(raw.safetyWarning);
  const safetyWarning = warningText.length > 0 ? warningText : null;

  const summary = asTrimmedString(raw.summary);

  const steps: DiagnosisStep[] = [];
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        return;
      }
      const record = entry as Record<string, unknown>;
      const stepTitle = asTrimmedString(record.title);
      const stepDetail = asTrimmedString(record.detail);
      if (!stepTitle && !stepDetail) {
        return;
      }
      const stepNum =
        typeof record.stepNumber === 'number' && Number.isFinite(record.stepNumber)
          ? Math.max(1, Math.round(record.stepNumber))
          : idx + 1;
      steps.push({
        stepNumber: stepNum,
        title: stepTitle || `${idx + 1}.`,
        detail: stepDetail,
      });
    });
  }

  const shoppingList: ShoppingListItem[] = [];
  if (Array.isArray(raw.shoppingList)) {
    raw.shoppingList.forEach((entry) => {
      if (!entry || typeof entry !== 'object') {
        return;
      }
      const record = entry as Record<string, unknown>;
      const item = asTrimmedString(record.item);
      if (!item) {
        return;
      }
      shoppingList.push({
        item,
        quantity: asTrimmedString(record.quantity) || '1x',
        purpose: asTrimmedString(record.purpose),
      });
    });
  }

  const followUpQuestions: string[] = [];
  if (Array.isArray(raw.followUpQuestions)) {
    raw.followUpQuestions.forEach((entry) => {
      const q = asTrimmedString(entry);
      if (q && followUpQuestions.length < 4) {
        followUpQuestions.push(q);
      }
    });
  }

  return {
    category,
    title,
    confidence,
    urgency,
    safetyWarning,
    summary,
    steps,
    shoppingList,
    followUpQuestions,
  };
}

export async function analyzeDiagnosticCase(params: {
  locale: Locale;
  image?: CompressedImageResult | null;
  userNote?: string;
}): Promise<{
  diagnosis: DiagnosisResult;
  model: GeminiModel;
  route: AiExecutionRoute;
}> {
  const note = params.userNote?.trim() ?? '';
  if (!params.image && !note) {
    throw new Error('Either an image or a description is required for diagnostics');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';
  const systemInstruction = [
    'You are DomIQ Diagnostics, a practical specialist for indoor/garden plants and household DIY, plumbing, appliances, and electronics repairs.',
    `Write EVERY human-readable JSON field exclusively in ${languageLabel}.`,
    'Return ONLY a single valid JSON object matching this exact schema (no markdown, no extra text):',
    '{',
    '  "category": "plant" | "diy",',
    '  "title": string,',
    '  "confidence": "high" | "medium" | "low",',
    '  "urgency": "low" | "medium" | "critical",',
    '  "safetyWarning": string | null,',
    '  "summary": string,',
    '  "steps": [{ "stepNumber": number, "title": string, "detail": string }],',
    '  "shoppingList": [{ "item": string, "quantity": string, "purpose": string }],',
    '  "followUpQuestions": string[]',
    '}',
    'Rules:',
    '- Set "safetyWarning" whenever 230V mains electricity, gas, water leaks, sharp tools, mold, chemicals, or pet/child-toxic plants are involved; otherwise null.',
    '- Provide 3 to 6 clear, actionable steps ordered logically.',
    '- Keep "shoppingList" concise with practical hardware store or garden supplies (or [] if none needed).',
    '- Provide 2 to 3 short "followUpQuestions" the homeowner might want to ask next.',
  ].join('\n');

  const parts: GeminiPart[] = [];
  if (params.image) {
    parts.push({
      inlineData: {
        mimeType: params.image.mimeType,
        data: params.image.base64Data,
      },
    });
  }

  const defaultPrompt =
    params.locale === 'pl'
      ? 'Przeanalizuj to zdjęcie i przygotuj ustrukturyzowaną diagnozę.'
      : 'Analysiere dieses Foto und erstelle eine strukturierte Diagnose.';

  parts.push({
    text: note || defaultPrompt,
  });

  const response = await routeGeminiRequest({
    module: 'diagnostics',
    locale: params.locale,
    systemInstruction,
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: 2048,
    },
  });

  const rawParsed = parseJsonFromAi<RawDiagnosisPayload>(response.text);
  const diagnosis = normalizeDiagnosisResult(rawParsed, params.locale);

  return {
    diagnosis,
    model: response.model,
    route: response.route,
  };
}

export async function askDiagnosticFollowUp(params: {
  locale: Locale;
  diagnosis: DiagnosisResult;
  qaThread: DiagnosisQaTurn[];
  question: string;
  image?: CompressedImageResult | null;
}): Promise<string> {
  const cleanQuestion = params.question.trim();
  if (!cleanQuestion) {
    throw new Error('Follow-up question must not be empty');
  }

  const languageLabel = params.locale === 'pl' ? 'Polski (pl)' : 'Deutsch (de)';
  const systemInstruction = [
    'You are DomIQ Diagnostics continuing a plant or DIY repair consultation.',
    `Respond concisely and practically in ${languageLabel} using plain text (no JSON wrapper).`,
    'Keep safety first when electrical, water, or chemical risks are discussed.',
  ].join('\n');

  const stepsContext = params.diagnosis.steps
    .map((step) => `${step.stepNumber}. ${step.title}: ${step.detail}`)
    .join('\n');

  const contextSummary = [
    `Diagnosis Title: ${params.diagnosis.title}`,
    `Category: ${params.diagnosis.category} | Urgency: ${params.diagnosis.urgency}`,
    `Summary: ${params.diagnosis.summary}`,
    stepsContext ? `Steps:\n${stepsContext}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const contents: GeminiContent[] = [];

  const initialParts: GeminiPart[] = [];
  if (params.image) {
    initialParts.push({
      inlineData: {
        mimeType: params.image.mimeType,
        data: params.image.base64Data,
      },
    });
  }
  initialParts.push({ text: contextSummary });

  contents.push({ role: 'user', parts: initialParts });
  contents.push({
    role: 'model',
    parts: [{ text: params.diagnosis.summary || params.diagnosis.title }],
  });

  for (const turn of params.qaThread) {
    contents.push({ role: 'user', parts: [{ text: turn.question }] });
    contents.push({ role: 'model', parts: [{ text: turn.answer }] });
  }

  contents.push({ role: 'user', parts: [{ text: cleanQuestion }] });

  const response = await routeGeminiRequest({
    module: 'diagnostics',
    locale: params.locale,
    systemInstruction,
    contents,
    generationConfig: {
      maxOutputTokens: 1024,
    },
  });

  return response.text;
}

export function formatShoppingListText(
  diagnosis: DiagnosisResult,
  locale: Locale,
): string {
  const header =
    locale === 'pl'
      ? `Lista zakupów DomIQ – ${diagnosis.title}:`
      : `DomIQ Einkaufsliste – ${diagnosis.title}:`;

  const lines = diagnosis.shoppingList.map((entry) => {
    const purposeSuffix = entry.purpose ? ` (${entry.purpose})` : '';
    return `• ${entry.quantity} ${entry.item}${purposeSuffix}`;
  });

  return [header, ...lines].join('\n');
}

export function buildShoppingWhatsAppUrl(
  diagnosis: DiagnosisResult,
  locale: Locale,
): string {
  const text = formatShoppingListText(diagnosis, locale);
  return 'https:' + '//api.whatsapp.com/send?text=' + encodeURIComponent(text);
}

function sanitizeHistoryEntry(entry: SavedDiagnosisEntry): SavedDiagnosisEntry {
  const safeUserNote = isDataImageString(entry.userNote) ? '' : entry.userNote.slice(0, 1000);
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    locale: entry.locale === 'pl' ? 'pl' : 'de',
    userNote: safeUserNote,
    hadPhoto: Boolean(entry.hadPhoto),
    result: normalizeDiagnosisResult(entry.result as unknown as RawDiagnosisPayload, entry.locale),
    checkedSteps: Array.isArray(entry.checkedSteps)
      ? entry.checkedSteps.filter((n): n is number => typeof n === 'number')
      : [],
    checkedShopping: Array.isArray(entry.checkedShopping)
      ? entry.checkedShopping.filter((n): n is number => typeof n === 'number')
      : [],
    qaThread: Array.isArray(entry.qaThread)
      ? entry.qaThread
          .filter(
            (turn): turn is DiagnosisQaTurn =>
              Boolean(turn) &&
              typeof turn.question === 'string' &&
              typeof turn.answer === 'string' &&
              typeof turn.createdAt === 'string',
          )
          .map((turn) => ({
            question: isDataImageString(turn.question) ? '' : turn.question,
            answer: isDataImageString(turn.answer) ? '' : turn.answer,
            createdAt: turn.createdAt,
          }))
      : [],
  };
}

function persistHistory(entries: SavedDiagnosisEntry[]): void {
  try {
    window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Safari Private Mode oder Quota-Limit still ignorieren
  }
}

export function loadDiagnosisHistory(): SavedDiagnosisEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter((item): item is SavedDiagnosisEntry => Boolean(item && typeof item === 'object' && typeof (item as SavedDiagnosisEntry).id === 'string'))
      .map(sanitizeHistoryEntry)
      .slice(0, MAX_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function saveDiagnosisEntry(
  entry: SavedDiagnosisEntry,
): SavedDiagnosisEntry[] {
  const sanitized = sanitizeHistoryEntry(entry);
  const existing = loadDiagnosisHistory().filter((item) => item.id !== sanitized.id);
  const next = [sanitized, ...existing].slice(0, MAX_HISTORY_ENTRIES);
  persistHistory(next);
  return next;
}

export function deleteDiagnosisEntry(id: string): SavedDiagnosisEntry[] {
  const next = loadDiagnosisHistory().filter((item) => item.id !== id);
  persistHistory(next);
  return next;
}