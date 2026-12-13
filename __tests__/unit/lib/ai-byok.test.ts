import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normaliseStoredAiKey,
  readAiByok,
  removeAiByok,
  saveAiByok,
  subscribeAiByok,
} from '@/lib/ai-byok';

/** A minimal in-memory `localStorage`; the node test environment has none. */
function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    clear: () => entries.clear(),
  };
}

const USER = 'user-1';

describe('ai-byok storage', () => {
  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal('window', {
      localStorage: storage,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips a saved key for one account and leaves another account empty', () => {
    const saved = saveAiByok(USER, 'sk-live-key');

    expect(saved?.apiKey).toBe('sk-live-key');
    expect(saved?.savedAt).toEqual(expect.any(String));
    expect(readAiByok(USER)).toEqual(saved);
    expect(readAiByok('user-2')).toBeNull();
  });

  it('overwrites the previous key instead of keeping both', () => {
    saveAiByok(USER, 'sk-first');
    saveAiByok(USER, 'sk-second');

    expect(readAiByok(USER)?.apiKey).toBe('sk-second');
  });

  it('removes the entry and notifies subscribers', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAiByok(listener);
    saveAiByok(USER, 'sk-live-key');
    removeAiByok(USER);

    expect(readAiByok(USER)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('degrades a hand-edited entry to no key', () => {
    storage.setItem(`studiq.ai.byok.${USER}.v1`, JSON.stringify({ apiKey: 42 }));
    expect(readAiByok(USER)).toBeNull();

    storage.setItem(`studiq.ai.byok.${USER}.v1`, 'not json');
    expect(readAiByok(USER)).toBeNull();

    storage.setItem(`studiq.ai.byok.${USER}.v1`, JSON.stringify({ apiKey: '   ' }));
    expect(readAiByok(USER)).toBeNull();
  });

  it('rejects a key with control characters and keeps savedAt optional on read', () => {
    expect(normaliseStoredAiKey({ apiKey: 'sk-a\nb' })).toBeNull();
    expect(normaliseStoredAiKey({ apiKey: 'sk-live-key' })).toEqual({
      apiKey: 'sk-live-key',
      savedAt: null,
    });
  });

  it('refuses to store an unusable value', () => {
    expect(saveAiByok(USER, '')).toBeNull();
    expect(saveAiByok(USER, 'x'.repeat(5000))).toBeNull();
  });
});
