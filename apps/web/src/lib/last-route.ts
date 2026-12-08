import { parseStoredRoute, type StoredRoute } from '@/lib/launch-target';

/**
 * `localStorage` key under which one user's last route is remembered. It carries
 * the user id, so a second account on the same browser never inherits the first
 * account's route (the same shape as `studiq:hint:<userId>:<id>`).
 */
export function lastRouteStorageKey(userId: string): string {
  return `studiq:last-route:${userId}`;
}

/** `localStorage`, or `null` on the server and when the browser refuses it. */
function storage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readLastRoute(userId: string): StoredRoute | null {
  try {
    return parseStoredRoute(storage()?.getItem(lastRouteStorageKey(userId)) ?? null);
  } catch {
    return null;
  }
}

/**
 * Persist one route. A quota or private-mode failure is ignored: the launch
 * hint is optional and must never break navigation.
 */
export function writeLastRoute(userId: string, value: StoredRoute): void {
  try {
    storage()?.setItem(lastRouteStorageKey(userId), JSON.stringify(value));
  } catch {
    // Ignored by design (see above).
  }
}

export function clearLastRoute(userId: string): void {
  try {
    storage()?.removeItem(lastRouteStorageKey(userId));
  } catch {
    // Ignored by design (see above).
  }
}
