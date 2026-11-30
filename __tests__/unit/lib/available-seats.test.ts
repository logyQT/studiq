import { availableSeats, seatRefusal } from '@/lib/seats';
import { describe, expect, it } from 'vitest';

describe('availableSeats (#1068)', () => {
  it('subtracts the assignments from the pool total', () => {
    expect(availableSeats(10, 3)).toBe(7);
  });

  it('never reports a negative count for a pool below its assigned count', () => {
    // Pre-fix rows can still carry total < assigned (the service accepted it and
    // nothing clamped the read), so the seats page must not render "-1".
    expect(availableSeats(0, 1)).toBe(0);
    expect(availableSeats(1, 4)).toBe(0);
  });
});

describe('seatRefusal (#1511 PR4)', () => {
  it('names the scheduled reduction and its date when the pool is capped by one', () => {
    expect(seatRefusal({ pendingQuantity: 3, pendingQuantityAt: '2027-02-01T00:00:00Z' })).toEqual({
      kind: 'scheduled',
      quantity: 3,
      at: '2027-02-01T00:00:00Z',
    });
  });

  it('falls back to the full-pool sentence when no reduction is pending', () => {
    expect(seatRefusal({ pendingQuantity: null, pendingQuantityAt: null })).toEqual({
      kind: 'full',
    });
    // The picked pool can be missing from a stale read; the refusal still renders.
    expect(seatRefusal(undefined)).toEqual({ kind: 'full' });
  });
});
