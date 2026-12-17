import { hasControlCharacter } from '@/lib/control-characters';
import { isRecord } from '@/lib/unknown-value';

export const AI_BYOK_EFFORTS = ['low', 'medium', 'high'] as const;
export type AiByokEffort = (typeof AI_BYOK_EFFORTS)[number];

export function isAiByokEffort(value: string): value is AiByokEffort {
  return AI_BYOK_EFFORTS.some((effort) => effort === value);
}

/**
 * A caller-supplied provider credential for the staging BYOK setting. It lives
 * in this browser only, per account, and the server holds it for one request.
 * Nothing here talks to the API: the chat request attaches it.
 */
export interface StoredAiKey {
  apiKey: string;
  /** OpenAI-compatible endpoint; the deployment default when absent. */
  baseUrl?: string;
  /** Model identifier; the deployment default when absent. */
  model?: string;
  /** Reasoning effort; the provider default when absent. */
  reasoningEffort?: AiByokEffort;
  /** ISO timestamp of the last save, `null` for a hand-edited entry. */
  savedAt: string | null;
}

export interface AiByokSaveInput {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: string;
}

const KEY_PREFIX = 'studiq.ai.byok.';
const MAX_KEY_LENGTH = 4096;
const MAX_BASE_URL_LENGTH = 2048;
const MAX_MODEL_LENGTH = 200;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

/** The per-account entry name: one saved key per signed-in user on this device. */
function storageKey(userId: string): string {
  return `${KEY_PREFIX}${userId}.v1`;
}

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Another tab's save reaches this one without a reload. */
function onStorage(event: StorageEvent): void {
  if (event.key === null || event.key.startsWith(KEY_PREFIX)) emit();
}

export function subscribeAiByok(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/** A trimmed optional text field: `undefined` when absent, `null` when invalid. */
function optionalText(value: unknown, maxLength: number): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength || hasControlCharacter(trimmed)) return null;
  return trimmed;
}

function cleanBaseUrl(value: unknown): string | undefined | null {
  const text = optionalText(value, MAX_BASE_URL_LENGTH);
  if (text === null) return null;
  if (text === undefined) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      return null;
    }
  } catch {
    return null;
  }
  return text;
}

function cleanModel(value: unknown): string | undefined | null {
  const text = optionalText(value, MAX_MODEL_LENGTH);
  if (text === null) return null;
  if (text === undefined) return undefined;
  return MODEL_PATTERN.test(text) ? text : null;
}

function cleanEffort(value: unknown): AiByokEffort | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return isAiByokEffort(trimmed) ? trimmed : null;
}

/**
 * Read one entry defensively. `localStorage` outlives a deploy and is
 * hand-editable, so a wrong shape, an empty value or a blocked storage read
 * degrades to "no key" instead of throwing inside a render.
 */
export function normaliseStoredAiKey(value: unknown): StoredAiKey | null {
  if (!isRecord(value)) return null;

  const { apiKey, savedAt } = value;
  if (typeof apiKey !== 'string') return null;
  const key = apiKey.trim();
  if (!key || key.length > MAX_KEY_LENGTH || hasControlCharacter(key)) return null;

  const baseUrl = cleanBaseUrl(value.baseUrl);
  const model = cleanModel(value.model);
  const reasoningEffort = cleanEffort(value.reasoningEffort);
  if (baseUrl === null || model === null || reasoningEffort === null) return null;

  return {
    apiKey: key,
    ...(baseUrl ? { baseUrl } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    savedAt: typeof savedAt === 'string' ? savedAt : null,
  };
}

export function readAiByok(userId: string | null | undefined): StoredAiKey | null {
  if (!userId) return null;
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (raw === null) return null;
    return normaliseStoredAiKey(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Save a credential for `userId`; `null` means the value was unusable or storage refused it. */
export function saveAiByok(
  userId: string | null | undefined,
  input: AiByokSaveInput,
): StoredAiKey | null {
  if (!userId) return null;
  if (typeof window === 'undefined') return null;

  const stored = normaliseStoredAiKey({ ...input, savedAt: new Date().toISOString() });
  if (stored === null) return null;

  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(stored));
    emit();
    return stored;
  } catch {
    return null;
  }
}

export function removeAiByok(userId: string | null | undefined): void {
  if (!userId) return;
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(storageKey(userId));
  } catch {
    // A blocked storage must not break the account screen.
  }
  emit();
}
