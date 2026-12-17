import { hasControlCharacter } from '@/lib/control-characters';
import { isRecord } from '@/lib/unknown-value';

/**
 * A caller-supplied provider key for the staging BYOK setting. It lives in this
 * browser only, per account, and the server holds it for one request. Nothing
 * here talks to the API: the chat request attaches the key.
 */
export interface StoredAiKey {
  apiKey: string;
  /** ISO timestamp of the last save, `null` for a hand-edited entry. */
  savedAt: string | null;
}

const KEY_PREFIX = 'studiq.ai.byok.';
const MAX_KEY_LENGTH = 4096;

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

/**
 * Read one key defensively. `localStorage` outlives a deploy and is hand-editable,
 * so a wrong shape, an empty value or a blocked storage read degrades to "no
 * key" instead of throwing inside a render.
 */
export function normaliseStoredAiKey(value: unknown): StoredAiKey | null {
  if (!isRecord(value)) return null;

  const { apiKey, savedAt } = value;
  if (typeof apiKey !== 'string') return null;
  const key = apiKey.trim();
  if (!key || key.length > MAX_KEY_LENGTH || hasControlCharacter(key)) return null;

  return { apiKey: key, savedAt: typeof savedAt === 'string' ? savedAt : null };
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

/** Save a key for `userId`; `null` means the value was unusable or storage refused it. */
export function saveAiByok(userId: string | null | undefined, apiKey: string): StoredAiKey | null {
  if (!userId) return null;
  if (typeof window === 'undefined') return null;

  const stored = normaliseStoredAiKey({ apiKey, savedAt: new Date().toISOString() });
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
