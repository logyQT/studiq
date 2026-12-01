import { availableSeats, seatRefusal, tierCardAction } from '@/lib/seats';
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

describe('tierCardAction (#1511 PR5)', () => {
  it('keeps the quantity control on the tier the organization already bills', () => {
    expect(tierCardAction({ live: true, held: true, livePoolCount: 1 })).toEqual({
      current: true,
      move: false,
      buy: false,
    });
  });

  it('offers a re-buy only when the target tier holds a cancelled row', () => {
    // The server refuses a second row for the tier and a move onto a held tier,
    // so a zero-total history row is a Buy and never a Move (finding 3).
    expect(tierCardAction({ live: false, held: true, livePoolCount: 1 })).toEqual({
      current: false,
      move: false,
      buy: true,
    });
  });

  it('offers both a move and a second pool when the target holds no row and one pool exists', () => {
    // PR4 allowed a second pool on another tier; PR5 adds the move beside it.
    expect(tierCardAction({ live: false, held: false, livePoolCount: 1 })).toEqual({
      current: false,
      move: true,
      buy: true,
    });
  });

  it('offers only a buy when no live pool exists', () => {
    expect(tierCardAction({ live: false, held: false, livePoolCount: 0 })).toEqual({
      current: false,
      move: false,
      buy: true,
    });
  });

  it('offers only a buy when two live pools make the move source ambiguous', () => {
    expect(tierCardAction({ live: false, held: false, livePoolCount: 2 })).toEqual({
      current: false,
      move: false,
      buy: true,
    });
  });
});
