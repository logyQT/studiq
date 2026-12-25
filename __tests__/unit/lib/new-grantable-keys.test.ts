import { describe, expect, it } from 'vitest';
import { newGrantableKeys, seenKeysStorageKey, takeSeenKeys } from '@/lib/new-grantable-keys';

const ceiling = ['flashcards', 'quiz', 'stats.insights'];

describe('newGrantableKeys', () => {
  it('reports what appeared since the last visit', () => {
    const added = newGrantableKeys({ ceiling, profile: 'none', seen: ['flashcards'] });

    expect(added).toEqual(['quiz', 'stats.insights']);
  });

  it('leaves out what a learner role already gets', () => {
    expect(newGrantableKeys({ ceiling, profile: 'learner', seen: [] })).toEqual(['stats.insights']);
  });

  it('reports nothing for a role that gets everything, or on a first visit', () => {
    expect(newGrantableKeys({ ceiling, profile: 'all', seen: [] })).toEqual([]);
    expect(newGrantableKeys({ ceiling, profile: 'none', seen: null })).toEqual([]);
  });
});

function memory() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function refuse(): never {
  throw new Error('SecurityError');
}

describe('takeSeenKeys', () => {
  it('returns the previous visit and records this one', () => {
    const storage = memory();

    expect(takeSeenKeys(storage, 'k', ['quiz'])).toBeNull();
    expect(takeSeenKeys(storage, 'k', ceiling)).toEqual(['quiz']);
    expect(takeSeenKeys(storage, 'k', ceiling)).toEqual(ceiling);
  });

  it('drops entries that are not keys', () => {
    const storage = memory();
    storage.setItem('k', '["quiz",1,null]');

    expect(takeSeenKeys(storage, 'k', ceiling)).toEqual(['quiz']);
  });

  it('reads a damaged marker as a first visit', () => {
    const storage = memory();
    storage.setItem('k', '{');

    expect(takeSeenKeys(storage, 'k', ceiling)).toBeNull();
    expect(storage.getItem('k')).toBe(JSON.stringify(ceiling));
    storage.setItem('k', '"quiz"');
    expect(takeSeenKeys(storage, 'k', ceiling)).toBeNull();
  });

  it('reads blocked storage as a first visit', () => {
    expect(takeSeenKeys({ getItem: refuse, setItem: refuse }, 'k', ceiling)).toBeNull();
  });

  it('reads a refusing write as a first visit', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    expect(takeSeenKeys(storage, 'k', ceiling)).toBeNull();
  });

  it('keeps one marker per admin and role', () => {
    expect(seenKeysStorageKey('u1', 'r1')).not.toBe(seenKeysStorageKey('u2', 'r1'));
    expect(seenKeysStorageKey('u1', 'r1')).not.toBe(seenKeysStorageKey('u1', 'r2'));
  });
});
