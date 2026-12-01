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
export interface TierCardActions {
  /** The organization bills this tier: the quantity control and "Current tier". */
  current: boolean;
  /** Move the one live pool here. */
  move: boolean;
  /** Buy a pool on this tier, in addition to any other pool. */
  buy: boolean;
}

/**
 * The actions a licence tier card offers (#1511 PR5). A live pool of its own
 * makes the card the current tier. A cancelled pool keeps a zero-total row, so
 * the tier is held: the server refuses a move onto a held tier, so it is a
 * re-buy only. A tier with no row is buyable, and it also takes a move when
 * exactly one live pool exists, so the source is never ambiguous.
 */
export function tierCardAction(input: {
  /** The organization has a live pool on this tier. */
  live: boolean;
  /** The organization has any row (live or zero-total history) on this tier. */
  held: boolean;
  /** How many live pools the organization has. */
  livePoolCount: number;
}): TierCardActions {
  if (input.live) return { current: true, move: false, buy: false };
  if (input.held) return { current: false, move: false, buy: true };
  if (input.livePoolCount === 1) return { current: false, move: true, buy: true };
  return { current: false, move: false, buy: true };
}
