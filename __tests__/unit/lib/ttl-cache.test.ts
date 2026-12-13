import { createTtlCache } from '@studiq/server/lib/ttl-cache';
import { describe, expect, it, vi } from 'vitest';

let release: (value: string) => void = () => {};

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

  it('shares one in-flight load between concurrent getOrLoad calls', async () => {
    const cache = createTtlCache<string>({ ttlMs: 60_000, maxEntries: 10, now: () => 0 });
    const load = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );

    const first = cache.getOrLoad('key', load);
    const second = cache.getOrLoad('key', load);

    expect(load).toHaveBeenCalledTimes(1);

    release('loaded');
    await expect(Promise.all([first, second])).resolves.toEqual(['loaded', 'loaded']);
    // The loaded value is now cached, so a later call does not load again.
    await expect(cache.getOrLoad('key', load)).resolves.toBe('loaded');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not cache a rejected load', async () => {
    const cache = createTtlCache<string>({ ttlMs: 60_000, maxEntries: 10, now: () => 0 });
    const load = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce('second');

    await expect(cache.getOrLoad('key', load)).rejects.toThrow('boom');
    await expect(cache.getOrLoad('key', load)).resolves.toBe('second');

    expect(load).toHaveBeenCalledTimes(2);
  });
});
