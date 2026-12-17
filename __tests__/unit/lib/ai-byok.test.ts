import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  normaliseStoredAiKey,
  readAiByok,
  removeAiByok,
  saveAiByok,
  subscribeAiByok,
} from '@/lib/ai-byok';

const USER = 'user-1';

interface FakeStorage {
  entries: Map<string, string>;
  getItem: ReturnType<typeof vi.fn>;
  setItem: ReturnType<typeof vi.fn>;
  removeItem: ReturnType<typeof vi.fn>;
}

/** A minimal in-memory `localStorage` whose methods are observables. */
function fakeStorage(): FakeStorage {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: vi.fn((key: string) => entries.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      entries.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      entries.delete(key);
    }),
  };
}

interface FakeWindow {
  storage: FakeStorage;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  /** The handler the module registered for the `storage` event. */
  storageHandler: () => ((event: { key: string | null }) => void) | undefined;
}

/** A `storage` event as far as the module reads it: only `key`. */
interface FakeStorageEvent {
  key: string | null;
}

function installWindow(): FakeWindow {
  const storage = fakeStorage();
  const handlers = new Map<string, (event: FakeStorageEvent) => void>();
  const addEventListener = vi.fn((type: string, handler: (event: FakeStorageEvent) => void) => {
    handlers.set(type, handler);
  });
  const removeEventListener = vi.fn((type: string) => {
    handlers.delete(type);
  });
  vi.stubGlobal('window', { localStorage: storage, addEventListener, removeEventListener });
  return {
    storage,
    addEventListener,
    removeEventListener,
    storageHandler: () => handlers.get('storage'),
  };
}

function storageEvent(key: string | null): FakeStorageEvent {
  return { key };
}

describe('ai-byok storage', () => {
  let fake: FakeWindow;

  beforeEach(() => {
    fake = installWindow();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('round-trips a saved key for one account and leaves another account empty', () => {
    const saved = saveAiByok(USER, 'sk-live-key');

    expect(saved?.apiKey).toBe('sk-live-key');
    expect(typeof saved?.savedAt).toBe('string');
    expect(readAiByok(USER)).toEqual(saved);
    expect(readAiByok('user-2')).toBeNull();
  });

  it('overwrites the previous key instead of keeping both', () => {
    saveAiByok(USER, 'sk-first');
    saveAiByok(USER, 'sk-second');

    expect(readAiByok(USER)?.apiKey).toBe('sk-second');
  });

  it('removes the entry and notifies every subscriber', () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribeAiByok(first);
    const unsubscribeSecond = subscribeAiByok(second);

    saveAiByok(USER, 'sk-live-key');
    removeAiByok(USER);

    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
    expect(readAiByok(USER)).toBeNull();
    unsubscribeFirst();
    unsubscribeSecond();
  });

  it('adds one storage listener for the first subscriber and not the second', () => {
    const unsubscribeFirst = subscribeAiByok(vi.fn());
    expect(fake.addEventListener).toHaveBeenCalledWith('storage', expect.any(Function));

    const unsubscribeSecond = subscribeAiByok(vi.fn());
    expect(fake.addEventListener).toHaveBeenCalledTimes(1);

    unsubscribeFirst();
    expect(fake.removeEventListener).not.toHaveBeenCalled();

    unsubscribeSecond();
    expect(fake.removeEventListener).toHaveBeenCalledWith('storage', expect.any(Function));
    expect(fake.removeEventListener).toHaveBeenCalledTimes(1);
  });

  it('adds nothing when there is no window', () => {
    vi.unstubAllGlobals();

    expect(() => {
      const unsubscribe = subscribeAiByok(vi.fn());
      unsubscribe();
    }).not.toThrow();
  });

  it('emits on a whole-storage event and on its own prefix, and ignores another key', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAiByok(listener);
    const handler = fake.storageHandler();
    if (!handler) throw new Error('the module registered no storage handler');

    handler(storageEvent(null));
    handler(storageEvent('studiq.ai.byok.user-1.v1'));
    handler(storageEvent('some-other-key'));

    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('degrades a hand-edited entry to no key', () => {
    fake.storage.entries.set(`studiq.ai.byok.${USER}.v1`, JSON.stringify({ apiKey: 42 }));
    expect(readAiByok(USER)).toBeNull();

    fake.storage.entries.set(`studiq.ai.byok.${USER}.v1`, 'not json');
    expect(readAiByok(USER)).toBeNull();

    fake.storage.entries.set(`studiq.ai.byok.${USER}.v1`, JSON.stringify({ apiKey: '   ' }));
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
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });

  it('rejects a value that is not a record, including an array carrying the fields', () => {
    expect(normaliseStoredAiKey('sk-live-key')).toBeNull();
    expect(normaliseStoredAiKey(Object.assign([], { apiKey: 'sk-live-key' }))).toBeNull();
  });

  it('rejects a non-string apiKey and a key longer than the bound', () => {
    expect(normaliseStoredAiKey({ apiKey: 42 })).toBeNull();
    expect(normaliseStoredAiKey({ apiKey: 'x'.repeat(4097) })).toBeNull();
    expect(normaliseStoredAiKey({ apiKey: 'x'.repeat(4096) })?.apiKey).toHaveLength(4096);
  });

  it('drops a non-string savedAt and trims the key', () => {
    expect(normaliseStoredAiKey({ apiKey: '  sk-live-key  ', savedAt: 42 })).toEqual({
      apiKey: 'sk-live-key',
      savedAt: null,
    });
  });

  it('reads nothing for a missing user id, even when that id has an entry', () => {
    fake.storage.entries.set('studiq.ai.byok.null.v1', JSON.stringify({ apiKey: 'sk-live-key' }));

    expect(readAiByok(null)).toBeNull();
    expect(readAiByok(undefined)).toBeNull();
  });

  it('reads nothing without a window', () => {
    vi.unstubAllGlobals();

    expect(readAiByok(USER)).toBeNull();
  });

  it('reads nothing for a missing entry or a throwing getItem', () => {
    expect(readAiByok(USER)).toBeNull();

    fake.storage.getItem.mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(readAiByok(USER)).toBeNull();
  });

  it('saves nothing for a missing user id', () => {
    expect(saveAiByok(null, 'sk-live-key')).toBeNull();
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });

  it('saves nothing without a window', () => {
    vi.unstubAllGlobals();

    expect(saveAiByok(USER, 'sk-live-key')).toBeNull();
  });

  it('answers null when storage refuses the write', () => {
    fake.storage.setItem.mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    expect(saveAiByok(USER, 'sk-live-key')).toBeNull();
  });

  it('removes nothing for a missing user id and swallows a blocked remove', () => {
    expect(() => removeAiByok(null)).not.toThrow();
    expect(fake.storage.removeItem).not.toHaveBeenCalled();

    fake.storage.removeItem.mockImplementation(() => {
      throw new Error('storage blocked');
    });
    expect(() => removeAiByok(USER)).not.toThrow();
  });

  it('removes without a window', () => {
    vi.unstubAllGlobals();

    expect(() => removeAiByok(USER)).not.toThrow();
  });
});
