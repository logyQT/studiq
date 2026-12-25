import type { Rating } from '@studiq/server/models/flashcard-spaced-repetition.model';
import { flashcardSpacedRepetitionService } from '@studiq/server/services/flashcard-spaced-repetition.service';
import { describe, expect, it } from 'vitest';

const reviewInput = (
  overrides: Partial<{
    learningState: 'new' | 'learning' | 'review' | 'relearning';
    currentStep: number;
    learningSteps: number[];
    rating: Rating;
    easinessFactor: number;
    interval: number;
    repetitions: number;
    lapseCount: number;
    leechThreshold: number;
  }> = {},
) => ({
  learningState: 'review' as const,
  currentStep: 0,
  learningSteps: [1, 10],
  rating: 3 as Rating,
  easinessFactor: 2.5,
  interval: 0,
  repetitions: 0,
  lapseCount: 0,
  leechThreshold: 8,
  ...overrides,
});

describe('FlashcardSpacedRepetitionService', () => {
  describe('calculateNextReview - review state (SM-2)', () => {
    it('rating 4 (Easy) on a first review: fixed 1-day step, EF increases', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          rating: 4,
          easinessFactor: 2.5,
          interval: 0,
          repetitions: 0,
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.newRepetitions).toBe(1);
      expect(result.newInterval).toBe(1);
      expect(result.newEasinessFactor).toBe(2.6);
    });

    it('rating 4 (Easy) on a second review: fixed 6-day step', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          rating: 4,
          easinessFactor: 2.5,
          interval: 1,
          repetitions: 1,
        }),
      );

      expect(result.newRepetitions).toBe(2);
      expect(result.newInterval).toBe(6);
    });

    it('rating 4 (Easy) on a third review: base × EF', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          rating: 4,
          easinessFactor: 2.5,
          interval: 6,
          repetitions: 2,
        }),
      );

      expect(result.newRepetitions).toBe(3);
      expect(result.newInterval).toBe(15);
    });

    it('Hard, Good and Easy share the canonical interval and update EF differently', () => {
      const card = { easinessFactor: 2.28, interval: 13, repetitions: 4 };
      const hard = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 2 }),
      );
      const good = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 3 }),
      );
      const easy = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 4 }),
      );

      expect(hard.newInterval).toBe(30);
      expect(good.newInterval).toBe(30);
      expect(easy.newInterval).toBe(30);
      expect(hard.newEasinessFactor).toBe(1.96);
      expect(good.newEasinessFactor).toBe(2.14);
      expect(easy.newEasinessFactor).toBe(2.38);
    });

    it('uses the fixed 1-day step for every passing rating at a 1-day base', () => {
      const card = { easinessFactor: 1.3, interval: 1, repetitions: 0 };
      const intervals = ([2, 3, 4] as const).map(
        (rating) =>
          flashcardSpacedRepetitionService.calculateNextReview(reviewInput({ ...card, rating }))
            .newInterval,
      );

      expect(intervals).toEqual([1, 1, 1]);
    });

    it('uses the pre-update EF for the interval, then updates EF', () => {
      const card = { easinessFactor: 2.0, interval: 10, repetitions: 3 };
      const good = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 3 }),
      );
      const easy = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 4 }),
      );

      expect(good.newInterval).toBe(20);
      expect(good.newEasinessFactor).toBe(1.86);
      expect(easy.newInterval).toBe(20);
      expect(easy.newEasinessFactor).toBe(2.1);
    });

    it('caps the interval at 365 days', () => {
      const card = { easinessFactor: 2.5, interval: 300, repetitions: 3 };
      const hard = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 2 }),
      );
      const good = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 3 }),
      );
      const easy = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({ ...card, rating: 4 }),
      );

      expect(hard.newInterval).toBe(365);
      expect(good.newInterval).toBe(365);
      expect(easy.newInterval).toBe(365);
    });

    it('Again on review: lapse into relearning at step 0 and drops EF', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'review',
          rating: 1,
          lapseCount: 2,
        }),
      );

      expect(result.learningState).toBe('relearning');
      expect(result.learningStep).toBe(0);
      expect(result.lapseCount).toBe(3);
      expect(result.intervalUnit).toBe('minutes');
      expect(result.newEasinessFactor).toBe(1.7);
    });

    it('EF never goes below 1.3', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          rating: 3,
          easinessFactor: 1.3,
          interval: 1,
          repetitions: 0,
        }),
      );

      expect(result.newEasinessFactor).toBeGreaterThanOrEqual(1.3);
    });

    it('nextReviewAt is in the future for review', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          rating: 4,
          easinessFactor: 2.5,
          interval: 1,
          repetitions: 1,
        }),
      );

      const todayMidnight = new Date().setHours(0, 0, 0, 0);
      expect(result.nextReviewAt.getTime()).toBeGreaterThanOrEqual(todayMidnight);
      // The date is advanced by the interval, not left at today-midnight.
      expect(result.nextReviewAt.getTime()).toBeGreaterThan(todayMidnight + 24 * 60 * 60 * 1000);
    });
  });

  describe('calculateNextReview - new state', () => {
    it('Again on new card: starts learning at step 0 and drops EF', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'new',
          rating: 1,
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(0);
      expect(result.intervalUnit).toBe('minutes');
      expect(result.newInterval).toBe(1);
      expect(result.newEasinessFactor).toBe(1.7);
    });

    it('Hard on new card: stays on step 0 with a 1.5× delay and lowers EF', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'new',
          rating: 2,
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(2);
      expect(result.newEasinessFactor).toBe(2.18);
    });

    it('Good on new card: advances to the next learning step (10 min)', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'new',
          rating: 3,
          learningSteps: [1, 10],
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(1);
      expect(result.intervalUnit).toBe('minutes');
      expect(result.newInterval).toBe(10);
      expect(result.newEasinessFactor).toBe(2.36);
    });

    it('Easy on new card: graduates to review in 1 day and raises EF', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'new',
          rating: 4,
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.newInterval).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newRepetitions).toBe(1);
      expect(result.newEasinessFactor).toBe(2.6);
    });

    it('Good on new card graduates when the ladder has a single step', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'new',
          rating: 3,
          learningSteps: [5],
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newEasinessFactor).toBe(2.36);
    });
  });

  describe('calculateNextReview - learning state', () => {
    it('Again resets to step 0', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'learning',
          currentStep: 1,
          rating: 1,
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(1);
      expect(result.newEasinessFactor).toBe(1.7);
    });

    it('Hard stays on same step with 1.5× delay', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'learning',
          currentStep: 0,
          rating: 2,
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(Math.round(1 * 1.5));
      expect(result.newEasinessFactor).toBe(2.18);
    });

    it('Good advances to next step', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'learning',
          currentStep: 0,
          rating: 3,
          learningSteps: [1, 10],
        }),
      );

      expect(result.learningState).toBe('learning');
      expect(result.learningStep).toBe(1);
      expect(result.newInterval).toBe(10);
      expect(result.newEasinessFactor).toBe(2.36);
    });

    it('Good on last step graduates to review with 1 day and repetitions 1', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'learning',
          currentStep: 1,
          rating: 3,
          learningSteps: [1, 10],
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(1);
      expect(result.newRepetitions).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newEasinessFactor).toBe(2.36);

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);
      expect(result.nextReviewAt.getTime()).toBe(tomorrow.getTime());
    });

    it('Easy on a learning card graduates to review in 1 day from any step', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'learning',
          currentStep: 0,
          rating: 4,
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(1);
      expect(result.newRepetitions).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newEasinessFactor).toBe(2.6);
    });
  });

  describe('calculateNextReview - relearning state', () => {
    it('Good on last relearning step graduates to review with 1 day', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'relearning',
          currentStep: 1,
          rating: 3,
          learningSteps: [1, 10],
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.learningStep).toBe(0);
      expect(result.newInterval).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newEasinessFactor).toBe(2.36);
    });

    it('Easy on a relearning card graduates to review in 1 day', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'relearning',
          currentStep: 0,
          rating: 4,
        }),
      );

      expect(result.learningState).toBe('review');
      expect(result.newInterval).toBe(1);
      expect(result.newRepetitions).toBe(1);
      expect(result.intervalUnit).toBe('days');
      expect(result.newEasinessFactor).toBe(2.6);
    });

    it('Again resets to step 0 in relearning', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'relearning',
          currentStep: 1,
          rating: 1,
        }),
      );

      expect(result.learningState).toBe('relearning');
      expect(result.learningStep).toBe(0);
    });
  });

  describe('leech detection', () => {
    it('returns isLeech=true when lapseCount >= threshold', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'review',
          rating: 1,
          lapseCount: 7,
          leechThreshold: 8,
        }),
      );

      expect(result.isLeech).toBe(true);
      expect(result.lapseCount).toBe(8);
    });

    it('returns isLeech=false when below threshold', () => {
      const result = flashcardSpacedRepetitionService.calculateNextReview(
        reviewInput({
          learningState: 'review',
          rating: 3,
          lapseCount: 3,
          leechThreshold: 8,
        }),
      );

      expect(result.isLeech).toBe(false);
    });

    it('checkLeech returns true when lapseCount >= threshold', () => {
      expect(flashcardSpacedRepetitionService.checkLeech(8, 8)).toBe(true);
      expect(flashcardSpacedRepetitionService.checkLeech(9, 8)).toBe(true);
    });

    it('checkLeech returns false when lapseCount < threshold', () => {
      expect(flashcardSpacedRepetitionService.checkLeech(7, 8)).toBe(false);
      expect(flashcardSpacedRepetitionService.checkLeech(0, 8)).toBe(false);
    });
  });

  describe('mapToQuality', () => {
    it('maps rating 1 (Again) to quality 0', () => {
      expect(flashcardSpacedRepetitionService.mapToQuality(1)).toBe(0);
    });

    it('maps rating 2 (Hard) to quality 2', () => {
      expect(flashcardSpacedRepetitionService.mapToQuality(2)).toBe(2);
    });

    it('maps rating 3 (Good) to quality 3', () => {
      expect(flashcardSpacedRepetitionService.mapToQuality(3)).toBe(3);
    });

    it('maps rating 4 (Easy) to quality 5', () => {
      expect(flashcardSpacedRepetitionService.mapToQuality(4)).toBe(5);
    });
  });

  describe('getFuzzRangeDays', () => {
    it('returns 0 below the minimum fuzzable interval', () => {
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(0)).toBe(0);
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(1)).toBe(0);
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(2)).toBe(0);
    });

    it('returns at least 1 day once the interval is fuzzable', () => {
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(3)).toBe(1);
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(6)).toBe(1);
    });

    it('scales with the interval but caps at 3 days', () => {
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(40)).toBe(2);
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(100)).toBe(3);
      expect(flashcardSpacedRepetitionService.getFuzzRangeDays(365)).toBe(3);
    });
  });
});
