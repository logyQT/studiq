import { describe, expect, it } from 'vitest';
import { canUndoRating, splitPending, withoutRated } from '@/lib/review-undo';

const rating = (seq: number) => ({
  seq,
  flashcardId: `card-${seq}`,
  wasCorrect: true,
  confidenceLevel: 3,
});

describe('undo of the last rating (#1319)', () => {
  it('keeps the newest rating back from a flush', () => {
    expect(splitPending([rating(1), rating(2)], 1)).toEqual({
      send: [rating(1)],
      held: [rating(2)],
    });
    expect(splitPending([rating(1)], 1)).toEqual({ send: [], held: [rating(1)] });
    expect(splitPending([], 1)).toEqual({ send: [], held: [] });
  });

  it('sends everything when nothing is kept', () => {
    expect(splitPending([rating(1), rating(2)], 0)).toEqual({
      send: [rating(1), rating(2)],
      held: [],
    });
  });

  it('undoes only the newest rating that was never sent', () => {
    expect(canUndoRating([rating(1), rating(2)], 2, 1)).toBe(true);
    expect(canUndoRating([rating(1), rating(2)], 1, 0)).toBe(false);
    // A failed send puts the rating back in the buffer: it may be written already.
    expect(canUndoRating([rating(2)], 2, 2)).toBe(false);
    expect(canUndoRating([], 2, 1)).toBe(false);
  });

  it('leaves a card with a held rating out of a fetched batch', () => {
    const cards = [{ id: 'card-1' }, { id: 'card-2' }];

    expect(withoutRated(cards, [rating(2)])).toEqual([{ id: 'card-1' }]);
  });
});
