import { describe, expect, it } from 'vitest';
import { withMissedCard } from '@/lib/missed-cards';

// #1350: which cards a review session lists as missed.

describe('withMissedCard', () => {
  const first = { id: 'a' };
  const second = { id: 'b' };

  it('adds each wrong card once, in the order of the ratings', () => {
    const missed = [first, second, first].reduce<Array<{ id: string }>>(
      (list, card) => withMissedCard(list, card, false),
      [],
    );

    expect(missed).toEqual([first, second]);
  });

  it('leaves a correct card out', () => {
    expect(withMissedCard([first], second, true)).toEqual([first]);
  });
});
