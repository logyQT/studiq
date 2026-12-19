/** A limit counts as almost reached from this share of it. */
const NEAR_LIMIT = 0.8;

export type UsageLevel = 'unlimited' | 'ok' | 'near' | 'full';

/** How close `used` is to `limit`; a limit of `-1` is unlimited. */
export function usageLevel(used: number, limit: number): UsageLevel {
  if (limit === -1) return 'unlimited';
  if (used >= limit) return 'full';
  return used >= limit * NEAR_LIMIT ? 'near' : 'ok';
}
