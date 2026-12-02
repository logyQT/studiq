/** Quick picks for "new cards per day"; `0` (pause) is a separate button. */
export const NEW_CARDS_PRESETS = [5, 10, 20, 50] as const;

/** Same bound as the API (`MAX_NEW_CARDS_PER_DAY`). */
export const MAX_NEW_CARDS = 500;

/**
 * Reads a count field: digits only, 0 to `max`. Anything else (empty, text, decimals, negative,
 * too big) is `null`, so the form can refuse it instead of guessing.
 */
export function parseWholeNumber(raw: string, max: number): number | null {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= max ? value : null;
}

/** Reads the "new cards per day" field. */
export function parseNewCardsInput(raw: string): number | null {
  return parseWholeNumber(raw, MAX_NEW_CARDS);
}

/** The two daily settings a student edits in one form. */
export interface DailySettings {
  dailyReviewGoal: number;
  newCardsPerDay: number;
}

/**
 * The fields of `next` that differ from `current`. The request carries only these, so a save
 * that changes one setting cannot overwrite the other with a value that went stale.
 */
export function changedSettings(
  current: DailySettings,
  next: DailySettings,
): Partial<DailySettings> {
  const changed: Partial<DailySettings> = {};
  if (next.dailyReviewGoal !== current.dailyReviewGoal) {
    changed.dailyReviewGoal = next.dailyReviewGoal;
  }
  if (next.newCardsPerDay !== current.newCardsPerDay) {
    changed.newCardsPerDay = next.newCardsPerDay;
  }
  return changed;
}
