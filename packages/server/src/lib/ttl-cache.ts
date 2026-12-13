/**
 * A bounded, in-process TTL cache for a read that is safe to serve briefly
 * stale (the measured student-insights RPC).
 *
 * Scope is one process: a warm instance reuses entries, a cold one starts
 * empty, and two instances never share. No timer is scheduled — a serverless
 * instance freezes between requests, so an entry expires lazily on read.
 */
export interface TtlCacheOptions {
  ttlMs: number;
  maxEntries: number;
  /** Clock injection for tests. Reads the global clock on each call by default. */
  now?: () => number;
}

export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
}

interface Entry<T> {
  value: T;
  expiresAt: number;
}

export function createTtlCache<T>({
  ttlMs,
  maxEntries,
  now = () => Date.now(),
}: TtlCacheOptions): TtlCache<T> {
  const entries = new Map<string, Entry<T>>();

  function get(key: string): T | undefined {
    const entry = entries.get(key);
    if (!entry) return undefined;

    if (entry.expiresAt <= now()) {
      entries.delete(key);
      return undefined;
    }

    return entry.value;
  }

  function set(key: string, value: T): void {
    entries.set(key, { value, expiresAt: now() + ttlMs });

    // Insertion order is the eviction order: the oldest key leaves first.
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  return { get, set };
}
