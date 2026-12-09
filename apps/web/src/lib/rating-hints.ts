import type { Rating } from '@studiq/server/models/flashcard-spaced-repetition.model';
import { flashcardSpacedRepetitionService } from '@studiq/server/services/flashcard-spaced-repetition.service';

/** What a rating does to a card, in the unit the button shows (#1336). */
export type RatingHint =
  | { kind: 'less_than_minute' }
  | { kind: 'minutes' | 'days' | 'months'; count: number; approximate: boolean };

/** A review interval from this many days is shown in months. */
const MONTH_FROM_DAYS = 30;

/** The card's scheduling row as the practice endpoints serve it; any field may be missing. */
export interface HintCardState {
  learningState?: unknown;
  learningStep?: unknown;
  easinessFactor?: unknown;
  intervalValue?: unknown;
  repetitions?: unknown;
  sm2LapseCount?: unknown;
}

export interface HintSettings {
  learningSteps: number[];
  leechThreshold: number;
}

const LEARNING_STATES = ['new', 'learning', 'review', 'relearning'] as const;

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * One interval as a hint. A learning step is minutes; a review interval is days, or months from
 * 30 days. An interval that load balancing can shift (`getFuzzRangeDays`) is approximate: the
 * hint shows the nominal interval, not the balanced date.
 */
function toHint(value: number, unit: 'minutes' | 'days'): RatingHint {
  if (unit === 'minutes') {
    return value <= 1
      ? { kind: 'less_than_minute' }
      : { kind: 'minutes', count: Math.round(value), approximate: false };
  }
  const approximate = flashcardSpacedRepetitionService.getFuzzRangeDays(value) > 0;
  return value >= MONTH_FROM_DAYS
    ? { kind: 'months', count: Math.max(1, Math.round(value / MONTH_FROM_DAYS)), approximate }
    : { kind: 'days', count: value, approximate };
}

/**
 * What each of the four ratings would schedule for this card. It calls the function that writes
 * the real schedule, with the same inputs the server builds, so the hint and the schedule cannot
 * disagree. A card with no row yet is new.
 */
export function ratingHints(
  state: HintCardState | null,
  settings: HintSettings,
): Record<Rating, RatingHint> {
  const learningState =
    LEARNING_STATES.find((candidate) => candidate === state?.learningState) ?? 'new';
  const hintFor = (rating: Rating): RatingHint => {
    const result = flashcardSpacedRepetitionService.calculateNextReview({
      learningState,
      currentStep: numberOr(state?.learningStep, 0),
      learningSteps: settings.learningSteps,
      rating,
      easinessFactor: numberOr(state?.easinessFactor, 2.5),
      interval: numberOr(state?.intervalValue, 0),
      repetitions: numberOr(state?.repetitions, 0),
      lapseCount: numberOr(state?.sm2LapseCount, 0),
      leechThreshold: settings.leechThreshold,
    });
    return toHint(result.newInterval, result.intervalUnit);
  };
  return { 1: hintFor(1), 2: hintFor(2), 3: hintFor(3), 4: hintFor(4) };
}

/** The hint as the button shows it: `<1 min`, `10 min`, `1 d`, `~15 d`, `~3 mo`. */
export function formatRatingHint(
  hint: RatingHint,
  t: (
    key: 'less_than_minute' | 'minutes' | 'days' | 'months',
    values?: { count: number },
  ) => string,
): string {
  if (hint.kind === 'less_than_minute') return t('less_than_minute');
  return `${hint.approximate ? '~' : ''}${t(hint.kind, { count: hint.count })}`;
}
