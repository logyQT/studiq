/**
 * Seats left in a pool. Floored at zero: a row written before the
 * `org_seat_pools_total_not_below_assigned` constraint (or a cached one) can
 * still carry `total < assigned`, and the page must never show "-1" (#1068).
 */
export function availableSeats(total: number, assigned: number): number {
  return Math.max(0, total - assigned);
}

/** The pool facts that explain a refused assignment. */
export interface SeatRefusalPool {
  pendingQuantity: number | null;
  pendingQuantityAt: string | null;
}

/**
 * Why an assignment was refused, from the pool the manager picked. The API
 * answers `USAGE_LIMIT_EXCEEDED` for both causes, so the page decides which
 * sentence to show: a pool capped by a scheduled reduction names the count it
 * returns to and the date, instead of sending the manager to buy seats that a
 * pending reduction would drop again.
 */
export type SeatRefusal = { kind: 'full' } | { kind: 'scheduled'; quantity: number; at: string };

export function seatRefusal(pool: SeatRefusalPool | undefined): SeatRefusal {
  if (pool?.pendingQuantity != null && pool.pendingQuantityAt != null) {
    return { kind: 'scheduled', quantity: pool.pendingQuantity, at: pool.pendingQuantityAt };
  }
  return { kind: 'full' };
}

/** What a licence tier card offers for the tier it names. */
export type TierCardAction = 'current' | 'move' | 'buy';

/**
 * A tier the organization holds any row for is a Buy, never a Move: a cancelled
 * pool keeps a zero-total row, the server refuses a second row for the same tier
 * and refuses a move onto a held tier. A Move needs exactly one live pool, so
 * the source is never ambiguous (#1511 PR5).
 */
export function tierCardAction(input: {
  /** The organization has a live pool on this tier. */
  live: boolean;
  /** The organization has any row (live or zero-total history) on this tier. */
  held: boolean;
  /** How many live pools the organization has. */
  livePoolCount: number;
}): TierCardAction {
  if (input.live) return 'current';
  if (!input.held && input.livePoolCount === 1) return 'move';
  return 'buy';
}
