import { flashcardSpacedRepetitionService } from '@studiq/server/services/flashcard-spaced-repetition.service';
import { formatRatingHint, hintSettingsFor, ratingHints } from '@/lib/rating-hints';
import { describe, expect, it } from 'vitest';

// #1336: the hint under a rating button is what the scheduler would write for that rating.

const settings = { learningSteps: [1, 10], leechThreshold: 8 };

/** A translator that shows the key and the count it was given. */
const t = (key: string, values?: { count: number }) => (values ? `${key}:${values.count}` : key);

/** A review card one lapse short of the leech threshold, at the given stage of the ladder. */
const leechCard = (leechStage: number) => ({
  learningState: 'review',
  easinessFactor: 2.5,
  intervalValue: 10,
  repetitions: 4,
  sm2LapseCount: 7,
  leechStage,
});

describe('rating hints (#1336)', () => {
  it('shows the learning steps of a new card', () => {
    expect(ratingHints(null, settings)).toEqual({
      1: { kind: 'less_than_minute' },
      2: { kind: 'minutes', count: 2, approximate: false },
      3: { kind: 'minutes', count: 10, approximate: false },
      4: { kind: 'days', count: 4, approximate: true },
    });
  });

  it('shows the last learning step graduating to one day for Good and 4 days for Easy', () => {
    const hints = ratingHints({ learningState: 'learning', learningStep: 1 }, settings);

    expect(hints[3]).toEqual({ kind: 'days', count: 1, approximate: false });
    expect(hints[4]).toEqual({ kind: 'days', count: 4, approximate: true });
    expect(hints[1]).toEqual({ kind: 'less_than_minute' });
  });

  it('shows distinct days for the ratings of a review card, approximate from three days', () => {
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
    expect(hints[2]).toEqual({ kind: 'days', count: 7, approximate: true });
    expect(hints[3]).toEqual({ kind: 'days', count: 15, approximate: true });
    expect(hints[4]).toEqual({ kind: 'days', count: 20, approximate: true });
    expect(hints[1]).toEqual({ kind: 'less_than_minute' });
  });

  it('shows exact day counts past thirty days so distinct intervals stay distinct', () => {
    const hints = ratingHints(
      { learningState: 'review', easinessFactor: 2.5, intervalValue: 40, repetitions: 5 },
      settings,
    );

    expect(hints[2]).toEqual({ kind: 'days', count: 48, approximate: true });
    expect(hints[3]).toEqual({ kind: 'days', count: 100, approximate: true });
    expect(hints[4]).toEqual({ kind: 'days', count: 130, approximate: true });
  });

  it('does not mark a two day interval as approximate', () => {
    const hints = ratingHints(
      { learningState: 'review', intervalValue: 0, repetitions: 0 },
      settings,
    );

    expect(hints[2]).toEqual({ kind: 'days', count: 2, approximate: false });
  });

  it('shows the first step of a relearning card for Again', () => {
    const hints = ratingHints(
      { learningState: 'relearning', learningStep: 0 },
      { learningSteps: [10, 30], leechThreshold: 8 },
    );

    expect(hints[1]).toEqual({ kind: 'minutes', count: 10, approximate: false });
  });

  it('equals the interval the scheduler computes for every rating', () => {
    const inputs = {
      learningState: 'review' as const,
      currentStep: 0,
      learningSteps: settings.learningSteps,
      easinessFactor: 2.2,
      interval: 10,
      repetitions: 4,
      lapseCount: 1,
      leechThreshold: settings.leechThreshold,
    };
    const state = {
      learningState: 'review',
      easinessFactor: 2.2,
      intervalValue: 10,
      repetitions: 4,
      sm2LapseCount: 1,
    };
    const hints = ratingHints(state, settings);

    const again = flashcardSpacedRepetitionService.calculateNextReview({ ...inputs, rating: 1 });
    expect(hints[1]).toEqual({ kind: 'less_than_minute' });
    expect(again.intervalUnit).toBe('minutes');
    expect(again.newInterval).toBeLessThanOrEqual(1);

    for (const rating of [2, 3, 4] as const) {
      const real = flashcardSpacedRepetitionService.calculateNextReview({ ...inputs, rating });
      const hint = hints[rating];
      expect(hint.kind === 'days' ? hint.count : null).toBe(real.newInterval);
    }
  });

  it('formats distinct computed intervals as distinct text for all four ratings', () => {
    const state = {
      learningState: 'review',
      easinessFactor: 2.28,
      intervalValue: 13,
      repetitions: 4,
    };
    const hints = ratingHints(state, settings);

    const texts = ([1, 2, 3, 4] as const).map((rating) => formatRatingHint(hints[rating], t));
    expect(texts).toEqual(['less_than_minute', '~days:16', '~days:30', '~days:39']);
  });

  it('treats a state it does not know as a review card, as the scheduler does', () => {
    // `calculateNextReview` handles an unknown state as a review card, so the hint must too.
    expect(ratingHints({ learningState: 'mystery' }, settings)).toEqual(
      ratingHints({ learningState: 'review' }, settings),
    );
    expect(ratingHints({ learningState: 'mystery' }, settings)[3].kind).toBe('days');
  });

  it('treats a card with no state at all as new', () => {
    expect(ratingHints({}, settings)).toEqual(ratingHints(null, settings));
  });

  describe('a lapse that reaches the leech threshold', () => {
    it('shows the rest the card gets, not the learning step', () => {
      // Threshold 8, lapse count 7: Again is the 8th lapse. The card rests 7, then 30 days.
      expect(ratingHints(leechCard(0), settings)[1]).toEqual({
        kind: 'days',
        count: 7,
        approximate: false,
      });
      expect(ratingHints(leechCard(1), settings)[1]).toEqual({
        kind: 'days',
        count: 30,
        approximate: false,
      });
    });

    it('shows a suspension from the third stage', () => {
      expect(ratingHints(leechCard(2), settings)[1]).toEqual({ kind: 'suspended' });
    });

    it('leaves the other ratings and a lapse below the threshold alone', () => {
      expect(ratingHints(leechCard(0), settings)[3].kind).toBe('days');
      expect(ratingHints({ ...leechCard(0), sm2LapseCount: 3 }, settings)[1]).toEqual({
        kind: 'less_than_minute',
      });
    });

    it('does not advance the ladder again for a card still in learning', () => {
      // A learning-step Again is not a new lapse, however high the count already is.
      const learning = { learningState: 'learning', learningStep: 0, sm2LapseCount: 9 };
      expect(ratingHints(learning, settings)[1]).toEqual({ kind: 'less_than_minute' });
    });

    it('formats the suspension with its own word', () => {
      expect(formatRatingHint({ kind: 'suspended' }, (key) => `t:${key}`)).toBe('t:suspended');
    });
  });
});

describe('hintSettingsFor (#1336)', () => {
  const loaded = { ...settings, showRatingHints: true };

  it('gives the settings when hints are on outside cram', () => {
    expect(hintSettingsFor(false, loaded)).toBe(loaded);
  });

  it('gives nothing in cram, which never touches the schedule', () => {
    expect(hintSettingsFor(true, loaded)).toBeNull();
  });

  it('gives nothing when the student switched hints off or settings have not loaded', () => {
    expect(hintSettingsFor(false, { ...loaded, showRatingHints: false })).toBeNull();
    expect(hintSettingsFor(false, undefined)).toBeNull();
  });
});

describe('rating hints read a card row that is incomplete or wrong (#1336)', () => {
  const review = {
    learningState: 'review',
    learningStep: 0,
    easinessFactor: 2.5,
    intervalValue: 0,
    repetitions: 5,
    sm2LapseCount: 0,
  };
  // A state with one field replaced by a value that is not a finite number.
  const bad = [undefined, null, 'x', Number.NaN, Number.POSITIVE_INFINITY];

  it.each(bad)('falls back to the defaults of a fresh row for %s', (value) => {
    const expected = ratingHints(review, settings);
    const fields = ['easinessFactor', 'intervalValue', 'learningStep', 'sm2LapseCount'] as const;

    for (const field of fields) {
      expect(ratingHints({ ...review, [field]: value }, settings)).toEqual(expected);
    }
  });

  it('reads a missing interval as a one-day base, so Good is three days', () => {
    const hints = ratingHints({ learningState: 'review', easinessFactor: 2.5 }, settings);

    expect(hints[3]).toEqual({ kind: 'days', count: 3, approximate: true });
  });

  it('reads a missing lapse count as zero and a missing step as the first step', () => {
    const lapses = { ...settings, leechThreshold: 2 };
    expect(ratingHints({ learningState: 'review', repetitions: 3 }, lapses)[1]).toEqual({
      kind: 'less_than_minute',
    });
    expect(ratingHints({ learningState: 'learning' }, settings)[3]).toEqual({
      kind: 'minutes',
      count: 10,
      approximate: false,
    });
  });

  it('reads a missing easiness as 2.5', () => {
    const hints = ratingHints(
      { learningState: 'review', intervalValue: 10, repetitions: 4 },
      settings,
    );

    expect(hints[3]).toEqual({ kind: 'days', count: 25, approximate: true });
  });

  it('keeps a real number, zero included, instead of the default', () => {
    const hints = ratingHints({ ...review, easinessFactor: 1.3, intervalValue: 10 }, settings);

    expect(hints[3]).toEqual({ kind: 'days', count: 13, approximate: true });

    const zero = ratingHints({ ...review, easinessFactor: 0, intervalValue: 10 }, settings);
    expect(zero[3]).toEqual({ kind: 'days', count: 13, approximate: true });
    expect(zero[4]).toEqual({ kind: 'days', count: 14, approximate: true });
  });
});

describe('formatRatingHint (#1336)', () => {
  it('prints the unit and the count', () => {
    expect(formatRatingHint({ kind: 'minutes', count: 10, approximate: false }, t)).toBe(
      'minutes:10',
    );
    expect(formatRatingHint({ kind: 'days', count: 1, approximate: false }, t)).toBe('days:1');
  });

  it('marks an approximate interval with a tilde, and only that', () => {
    expect(formatRatingHint({ kind: 'days', count: 365, approximate: true }, t)).toBe('~days:365');
    expect(formatRatingHint({ kind: 'days', count: 15, approximate: true }, t)).toBe('~days:15');
    expect(formatRatingHint({ kind: 'less_than_minute' }, t)).toBe('less_than_minute');
  });
});
