/**
 * A bounded, in-process TTL cache for reads that are safe to serve briefly
 * stale (a measured insights RPC, the health probe).
 *
 * Scope is one process: a warm instance reuses entries, a cold one starts
 * empty, and two instances never share. No timer is scheduled — a serverless
 * instance freezes between requests, so an entry expires lazily on read.
 */
export interface TtlCacheOptions {
  ttlMs: number;
  /** Omit for a cache keyed by a single value; the entry map is then unbounded. */
  maxEntries?: number;
  /** Clock injection for tests. Reads the global clock on each call by default. */
  now?: () => number;
}

export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  /**
   * Serves a fresh entry, joins the load already in flight for the key, or
   * starts one. A rejected load is never cached, so the next call retries.
   */
  getOrLoad(key: string, load: () => Promise<T>): Promise<T>;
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
  const inFlight = new Map<string, Promise<T>>();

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
    if (maxEntries === undefined) return;

    // Insertion order is the eviction order: the oldest key leaves first.
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  function getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
    const cached = get(key);
    if (cached !== undefined) return Promise.resolve(cached);

    const pending = inFlight.get(key);
    if (pending) return pending;

    const loading = load().then(
      (value) => {
        inFlight.delete(key);
        set(key, value);
        return value;
      },
      (error: unknown) => {
        inFlight.delete(key);
        throw error;
      },
    );

    inFlight.set(key, loading);
    return loading;
  }

  return { get, set, getOrLoad };
}
