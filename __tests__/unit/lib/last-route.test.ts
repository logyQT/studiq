import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLastRoute,
  lastRouteStorageKey,
  readLastRoute,
  writeLastRoute,
} from '@/lib/last-route';

/** A `Storage` over a `Map`, so the suite needs no DOM. */
function fakeStorage(overrides: Partial<Storage> = {}): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
    ...overrides,
  };
}

function useStorage(storage: Storage): void {
  vi.stubGlobal('window', { localStorage: storage });
}

const entry = (path: string) => ({ path, orgId: 'org-1', at: 1_700_000_000_000 });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('last route storage', () => {
  it('round-trips what it wrote', () => {
    useStorage(fakeStorage());
    writeLastRoute('user-1', entry('/app/flashcards/deck-1'));

    expect(readLastRoute('user-1')).toEqual(entry('/app/flashcards/deck-1'));
  });

  it('answers nothing before anything is written', () => {
    useStorage(fakeStorage());

    expect(readLastRoute('user-1')).toBeNull();
  });

  it('keeps two users apart', () => {
    useStorage(fakeStorage());
    writeLastRoute('user-1', entry('/app/flashcards/deck-1'));

    expect(readLastRoute('user-2')).toBeNull();
    expect(lastRouteStorageKey('user-1')).not.toBe(lastRouteStorageKey('user-2'));
  });

  it('drops the entry on clear', () => {
    useStorage(fakeStorage());
    writeLastRoute('user-1', entry('/app'));
    clearLastRoute('user-1');

    expect(readLastRoute('user-1')).toBeNull();
  });

  it('ignores a value another writer corrupted', () => {
    const storage = fakeStorage();
    useStorage(storage);
    storage.setItem(lastRouteStorageKey('user-1'), '{not json');

    expect(readLastRoute('user-1')).toBeNull();
  });

  it('survives a browser that refuses to read', () => {
    useStorage(
      fakeStorage({
        getItem: () => {
          throw new Error('SecurityError');
        },
      }),
    );

    expect(readLastRoute('user-1')).toBeNull();
  });

  it('survives a full quota, because the hint is optional', () => {
    useStorage(
      fakeStorage({
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      }),
    );

    expect(() => writeLastRoute('user-1', entry('/app'))).not.toThrow();
  });

  it('answers nothing on the server', () => {
    expect(readLastRoute('user-1')).toBeNull();
  });
});
