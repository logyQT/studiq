import type {
  CalculateNextReviewInput,
  CalculateNextReviewOutput,
  LearningState,
  Rating,
} from '@studiq/server/models/flashcard-spaced-repetition.model';

/** Leeches rest 7 days after the threshold lapse, then 30 days, then suspend. */
export const LEECH_REST_DAYS = [7, 30] as const;

/** Multipliers for a review card's Hard and Easy intervals (#2012). */
export const HARD_MULTIPLIER = 1.2;
export const EASY_BONUS = 1.3;

/** Easy graduates a new, learning or relearning card straight to this many days. */
export const EASY_GRADUATION_DAYS = 4;

const LEARNING_STATES: LearningState[] = ['new', 'learning', 'review', 'relearning'];

/**
 * A stored `learning_state` as the scheduler reads it. A card with no row is new; an unknown
 * value is review, because `calculateNextReview` falls through to `handleReview`. The client
 * calls this too, so a hint decides the state exactly as the write does (#1336).
 */
export function toLearningState(value: unknown): LearningState {
  if (value === null || value === undefined) return 'new';
  return LEARNING_STATES.find((state) => state === value) ?? 'review';
}

function scheduleMinutes(delayMinutes: number): Date {
  return new Date(Date.now() + delayMinutes * 60 * 1000);
}

export class FlashcardSpacedRepetitionService {
  private readonly MAX_INTERVAL_DAYS = 365;
  private readonly FUZZ_MIN_INTERVAL_DAYS = 3;

  /**
   * Days of slack around a review-state interval that the caller may shift
   * next_review_at within (load balancing picks the least-crowded day in
   * this window instead of pure random fuzz). Zero below
   * FUZZ_MIN_INTERVAL_DAYS — fuzzing very short intervals risks moving a
   * review to today/yesterday. 5% of the interval, floor 1, cap 3 days,
   * mirroring the fuzz ranges other SM-2 implementations use to avoid
   * cards scheduled together clumping onto the same day indefinitely.
   */
  getFuzzRangeDays(intervalDays: number): number {
    if (intervalDays < this.FUZZ_MIN_INTERVAL_DAYS) return 0;
    return Math.max(1, Math.min(Math.round(intervalDays * 0.05), 3));
  }

  calculateNextReview(input: CalculateNextReviewInput): CalculateNextReviewOutput {
    switch (input.learningState) {
      case 'new':
        return this.handleNew(input);
      case 'learning':
        return this.handleLearningStep('learning', input);
      case 'review':
        return this.handleReview(input);
      case 'relearning':
        return this.handleLearningStep('relearning', input);
      default:
        return this.handleReview(input);
    }
  }

  checkLeech(lapseCount: number, threshold: number): boolean {
    return lapseCount >= threshold;
  }

  mapToQuality(rating: Rating): number {
    const mapping: Record<Rating, number> = { 1: 0, 2: 2, 3: 3, 4: 5 };
    return mapping[rating];
  }

  /**
   * Canonical SM-2 easiness-factor update, shared by every scheduling path so a
   * grade moves EF whether the card is new, learning, relearning or in review.
   * Clamped at 1.3 and rounded to 2 dp so stored values stay comparable across
   * paths (issue #340: EF used to be recalculated only for review cards).
   */
  private applyEasinessFactor(easinessFactor: number, rating: Rating): number {
    const quality = this.mapToQuality(rating);
    const next = easinessFactor + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
    return Math.round(Math.max(1.3, next) * 100) / 100;
  }

  /**
   * A brand-new card is by definition at step 0 of the learning ladder, so it
   * reuses the same "advance or graduate" logic as every later learning grade
   * instead of keeping a second copy that can drift (issue #340: Good on a new
   * card stayed on step 0 because this path ignored the rating).
   */
  private handleNew(input: CalculateNextReviewInput): CalculateNextReviewOutput {
    return this.handleLearningStep('learning', { ...input, currentStep: 0 });
  }

  private handleLearningStep(
    currentState: 'learning' | 'relearning',
    input: CalculateNextReviewInput,
  ): CalculateNextReviewOutput {
    const { currentStep, learningSteps, rating, easinessFactor, lapseCount, leechThreshold } =
      input;
    const totalSteps = learningSteps.length;

    switch (rating) {
      case 1: {
        const delay = learningSteps[0] ?? 1;
        return {
          learningState: currentState,
          learningStep: 0,
          newEasinessFactor: this.applyEasinessFactor(easinessFactor, rating),
          newInterval: delay,
          newRepetitions: 0,
          nextReviewAt: scheduleMinutes(delay),
          intervalUnit: 'minutes',
          lapseCount,
          isLeech: this.checkLeech(lapseCount, leechThreshold),
        };
      }
      case 2: {
        const base = learningSteps[Math.min(currentStep, totalSteps - 1)] ?? 1;
        const delay = Math.round(base * 1.5);
        return {
          learningState: currentState,
          learningStep: currentStep,
          newEasinessFactor: this.applyEasinessFactor(easinessFactor, rating),
          newInterval: delay,
          newRepetitions: 0,
          nextReviewAt: scheduleMinutes(delay),
          intervalUnit: 'minutes',
          lapseCount,
          isLeech: this.checkLeech(lapseCount, leechThreshold),
        };
      }
      case 3: {
        if (currentStep >= totalSteps - 1) {
          return this.graduateToReview(easinessFactor, lapseCount, leechThreshold, rating);
        }
        const nextStep = currentStep + 1;
        const delay = learningSteps[nextStep] ?? 10;
        return {
          learningState: currentState,
          learningStep: nextStep,
          newEasinessFactor: this.applyEasinessFactor(easinessFactor, rating),
          newInterval: delay,
          newRepetitions: 0,
          nextReviewAt: scheduleMinutes(delay),
          intervalUnit: 'minutes',
          lapseCount,
          isLeech: this.checkLeech(lapseCount, leechThreshold),
        };
      }
      default:
        return this.graduateToReview(easinessFactor, lapseCount, leechThreshold, rating);
    }
  }

  private handleReview(input: CalculateNextReviewInput): CalculateNextReviewOutput {
    if (input.rating === 1) {
      const newLapseCount = input.lapseCount + 1;
      const delay = input.learningSteps[0] ?? 1;
      const nextReviewAt = new Date(Date.now() + delay * 60 * 1000);
      return {
        learningState: 'relearning',
        learningStep: 0,
        newEasinessFactor: this.applyEasinessFactor(input.easinessFactor, input.rating),
        newInterval: delay,
        newRepetitions: input.repetitions,
        nextReviewAt,
        intervalUnit: 'minutes',
        lapseCount: newLapseCount,
        isLeech: this.checkLeech(newLapseCount, input.leechThreshold),
      };
    }

    const newRepetitions = input.repetitions + 1;
    const preUpdateFactor = input.easinessFactor;
    const base = Math.max(1, input.interval);

    // Interval maths uses the pre-update factor, then EF moves — SM-2 ordering.
    // Each guard keeps the previous rating strictly shorter at small intervals
    // and low EF, where rounding could collapse two ratings into one interval.
    const hard = Math.max(base + 1, Math.round(base * HARD_MULTIPLIER));
    const good = Math.max(hard + 1, Math.round(base * preUpdateFactor));
    const easy = Math.max(good + 1, Math.round(base * preUpdateFactor * EASY_BONUS));
    const selected = input.rating === 2 ? hard : input.rating === 3 ? good : easy;
    const newInterval = Math.min(selected, this.MAX_INTERVAL_DAYS);

    const nextReviewAt = new Date();
    nextReviewAt.setDate(nextReviewAt.getDate() + newInterval);
    nextReviewAt.setHours(0, 0, 0, 0);

    return {
      learningState: 'review',
      learningStep: 0,
      newEasinessFactor: this.applyEasinessFactor(preUpdateFactor, input.rating),
      newInterval,
      newRepetitions,
      nextReviewAt,
      intervalUnit: 'days',
      lapseCount: input.lapseCount,
      isLeech: this.checkLeech(input.lapseCount, input.leechThreshold),
    };
  }

  private graduateToReview(
    easinessFactor: number,
    lapseCount: number,
    leechThreshold: number,
    rating: Rating,
  ): CalculateNextReviewOutput {
    const days = rating === 4 ? EASY_GRADUATION_DAYS : 1;
    const nextReviewAt = new Date();
    nextReviewAt.setDate(nextReviewAt.getDate() + days);
    nextReviewAt.setHours(0, 0, 0, 0);

    return {
      learningState: 'review',
      learningStep: 0,
      newEasinessFactor: this.applyEasinessFactor(easinessFactor, rating),
      newInterval: days,
      newRepetitions: 1,
      nextReviewAt,
      intervalUnit: 'days',
      lapseCount,
      isLeech: this.checkLeech(lapseCount, leechThreshold),
    };
  }
}

export const flashcardSpacedRepetitionService = new FlashcardSpacedRepetitionService();
