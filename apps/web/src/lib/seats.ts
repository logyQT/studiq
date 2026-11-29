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
