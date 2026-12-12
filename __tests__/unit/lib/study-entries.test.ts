import { describe, expect, it } from 'vitest';
import { studyEntries } from '@/lib/study-entries';

// #1915: the learn page hid the new-card entry while any card was due, so the
// four combinations of (due, new left) were decided by one precedence boolean.

describe('studyEntries', () => {
  it('offers both entries when a card is due and a new card is left', () => {
    expect(studyEntries(3, 20)).toEqual({ review: true, learn: true });
  });

  it('offers review only when no new card is left', () => {
    expect(studyEntries(5, 0)).toEqual({ review: true, learn: false });
  });

  it('offers learn only when nothing is due', () => {
    expect(studyEntries(0, 20)).toEqual({ review: false, learn: true });
  });

  it('offers neither when nothing is due and no new card is left', () => {
    expect(studyEntries(0, 0)).toEqual({ review: false, learn: false });
  });

  it('counts a single card as available at the boundary', () => {
    expect(studyEntries(1, 0)).toEqual({ review: true, learn: false });
    expect(studyEntries(0, 1)).toEqual({ review: false, learn: true });
  });

  it('treats a negative count as none', () => {
    expect(studyEntries(-1, -1)).toEqual({ review: false, learn: false });
  });
});
