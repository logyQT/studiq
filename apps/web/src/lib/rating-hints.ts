import type { Rating } from '@studiq/server/models/flashcard-spaced-repetition.model';
import {
  flashcardSpacedRepetitionService,
  LEECH_REST_DAYS,
} from '@studiq/server/services/flashcard-spaced-repetition.service';

/** What a rating does to a card, in the unit the button shows (#1336). */
export type RatingHint =
  | { kind: 'less_than_minute' }
  | { kind: 'suspended' }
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
  leechStage?: unknown;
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
    // A new lapse at the threshold moves the leech ladder (`upsertReviewState`): the card then
    // rests 7 days, 30 days, or is suspended, whatever the learning step says.
    const lapseCount = numberOr(state?.sm2LapseCount, 0);
    if (result.lapseCount > lapseCount && result.lapseCount >= settings.leechThreshold) {
      const stage = Math.min(numberOr(state?.leechStage, 0) + 1, 3);
      if (stage === 3) return { kind: 'suspended' };
      const rest = LEECH_REST_DAYS[stage - 1] ?? LEECH_REST_DAYS[0];
      return {
        kind: rest >= MONTH_FROM_DAYS ? 'months' : 'days',
        count: rest >= MONTH_FROM_DAYS ? Math.round(rest / MONTH_FROM_DAYS) : rest,
        approximate: false,
      };
    }
    return toHint(result.newInterval, result.intervalUnit);
  };
  return { 1: hintFor(1), 2: hintFor(2), 3: hintFor(3), 4: hintFor(4) };
}

/** The hint as the button shows it: `<1 min`, `10 min`, `1 d`, `~15 d`, `~3 mo`. */
export function formatRatingHint(
  hint: RatingHint,
  t: (
    key: 'less_than_minute' | 'minutes' | 'days' | 'months' | 'suspended',
    values?: { count: number },
  ) => string,
): string {
  if (hint.kind === 'less_than_minute' || hint.kind === 'suspended') return t(hint.kind);
  return `${hint.approximate ? '~' : ''}${t(hint.kind, { count: hint.count })}`;
}

/**
 * The settings the buttons may show hints from, or null: never in cram, which does not touch
 * the schedule (#617), and never when the student switched the hints off or the settings have
 * not loaded.
 */
export function hintSettingsFor<S extends HintSettings & { showRatingHints: boolean }>(
  isCram: boolean,
  settings: S | undefined,
): S | null {
  return !isCram && settings?.showRatingHints ? settings : null;
}
