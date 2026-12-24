import { type EntitlementProfile, LEARNER_ENTITLEMENTS } from '@studiq/authz';
import type { FlagStorage } from '@/lib/onboarding-steps';

/**
 * The plan keys that appeared since the admin's last visit and that this role does not get
 * (#1483). A notification only: nothing here writes a grant. `seen` is `null` on the first
 * visit, which has no "since" to report.
 */
export function newGrantableKeys({
  ceiling,
  profile,
  seen,
}: {
  ceiling: readonly string[];
  profile: EntitlementProfile;
  seen: readonly string[] | null;
}): string[] {
  if (seen === null || profile === 'all') return [];
  const learner: readonly string[] = profile === 'learner' ? LEARNER_ENTITLEMENTS : [];
  return ceiling.filter((key) => !seen.includes(key) && !learner.includes(key));
}

/** One marker per admin and per role. It is UI state, not a grant store. */
export function seenKeysStorageKey(userId: string, roleId: string): string {
  return `studiq:role-seen-entitlements:${userId}:${roleId}`;
}

/**
 * Returns what the last visit saw and records this one. Blocked storage reports nothing, and a
 * damaged marker is replaced.
 */
export function takeSeenKeys(
  storage: FlagStorage,
  key: string,
  ceiling: readonly string[],
): string[] | null {
  try {
    const raw = storage.getItem(key);
    storage.setItem(key, JSON.stringify(ceiling));
    const stored: unknown = JSON.parse(String(raw));
    return Array.isArray(stored) ? stored.filter((item) => typeof item === 'string') : null;
  } catch {
    return null;
  }
}
