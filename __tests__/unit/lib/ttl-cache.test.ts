import { createTtlCache } from '@studiq/server/lib/ttl-cache';
import { describe, expect, it } from 'vitest';

describe('createTtlCache', () => {
  it('serves a value that is still inside its TTL', () => {
    let now = 1_000;
    const cache = createTtlCache<string>({ ttlMs: 60_000, maxEntries: 10, now: () => now });

    cache.set('key', 'value');

    now = 60_999;
    expect(cache.get('key')).toBe('value');
  });

  it('drops a value once its TTL has elapsed', () => {
    let now = 1_000;
    const cache = createTtlCache<string>({ ttlMs: 60_000, maxEntries: 10, now: () => now });

    cache.set('key', 'value');

    now = 61_000;
    expect(cache.get('key')).toBeUndefined();
  });

  it('evicts the oldest entry when maxEntries is exceeded', () => {
    const cache = createTtlCache<string>({ ttlMs: 60_000, maxEntries: 2, now: () => 0 });

    cache.set('oldest', 'a');
    cache.set('middle', 'b');
    cache.set('newest', 'c');

    expect(cache.get('oldest')).toBeUndefined();
    expect(cache.get('middle')).toBe('b');
    expect(cache.get('newest')).toBe('c');
  });
});
