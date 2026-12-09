import { flashcardSpacedRepetitionService } from '@studiq/server/services/flashcard-spaced-repetition.service';
import { ratingHints } from '@/lib/rating-hints';
import { describe, expect, it } from 'vitest';

// #1336: the hint under a rating button is what the scheduler would write for that rating.

const settings = { learningSteps: [1, 10], leechThreshold: 8 };

describe('rating hints (#1336)', () => {
  it('shows the learning steps of a new card', () => {
    expect(ratingHints(null, settings)).toEqual({
      1: { kind: 'less_than_minute' },
      2: { kind: 'minutes', count: 2, approximate: false },
      3: { kind: 'minutes', count: 10, approximate: false },
      4: { kind: 'days', count: 1, approximate: false },
    });
  });

  it('shows the last learning step graduating to one day', () => {
    const hints = ratingHints({ learningState: 'learning', learningStep: 1 }, settings);

    expect(hints[3]).toEqual({ kind: 'days', count: 1, approximate: false });
    expect(hints[1]).toEqual({ kind: 'less_than_minute' });
  });

  it('shows the days of a review card, approximate from three days', () => {
    const hints = ratingHints(
      {
        learningState: 'review',
        easinessFactor: 2.5,
        intervalValue: 6,
        repetitions: 2,
      },
      settings,
    );

    // 6 * 2.5 = 15 days: more than the fuzz minimum, so approximate.
    expect(hints[3]).toEqual({ kind: 'days', count: 15, approximate: true });
    expect(hints[1]).toEqual({ kind: 'less_than_minute' });
  });

  it('shows months from thirty days', () => {
    const hints = ratingHints(
      { learningState: 'review', easinessFactor: 2.5, intervalValue: 40, repetitions: 5 },
      settings,
    );

    expect(hints[3]).toEqual({ kind: 'months', count: 3, approximate: true });
  });

  it('does not mark a one or two day interval as approximate', () => {
    const hints = ratingHints(
      { learningState: 'review', intervalValue: 0, repetitions: 0 },
      settings,
    );

    expect(hints[3]).toEqual({ kind: 'days', count: 1, approximate: false });
  });

  it('shows the first step of a relearning card for Again', () => {
    const hints = ratingHints(
      { learningState: 'relearning', learningStep: 0 },
      { learningSteps: [10, 30], leechThreshold: 8 },
    );

    expect(hints[1]).toEqual({ kind: 'minutes', count: 10, approximate: false });
  });

  it('equals the interval the scheduler computes for every rating', () => {
    const state = {
      learningState: 'review',
      easinessFactor: 2.2,
      intervalValue: 10,
      repetitions: 4,
      sm2LapseCount: 1,
    };
    const hints = ratingHints(state, settings);

    for (const rating of [3, 4] as const) {
      const real = flashcardSpacedRepetitionService.calculateNextReview({
        learningState: 'review',
        currentStep: 0,
        learningSteps: settings.learningSteps,
        rating,
        easinessFactor: 2.2,
        interval: 10,
        repetitions: 4,
        lapseCount: 1,
        leechThreshold: settings.leechThreshold,
      });
      const hint = hints[rating];
      expect(hint.kind === 'days' ? hint.count : null).toBe(real.newInterval);
    }
  });

  it('falls back to a new card for a state it does not know', () => {
    expect(ratingHints({ learningState: 'mystery' }, settings)).toEqual(
      ratingHints(null, settings),
    );
  });
});
