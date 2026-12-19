/** Width at which the map switches from the five-cell window to the wrapping grid. */
export const QUESTION_MAP_NARROW_WIDTH = 480;

const WINDOW_SIZE = 5;
const MAX_ROWS = 2;
const CELL_SIZE = 30;
const GAP = 4;

export type QuestionCellState = 'answered' | 'unanswered' | 'passed';

/** Answering wins over passed: a question can leave the passed state by being answered. */
export function questionCellState(answered: boolean, passed: boolean): QuestionCellState {
  if (answered) return 'answered';
  if (passed) return 'passed';
  return 'unanswered';
}

/**
 * The five 0-based indexes of the narrow map window, centred on the current
 * question and clamped to the ends for the first and last questions.
 */
export function questionWindowSlice(current: number, total: number): number[] {
  if (total <= 0) return [];
  const count = Math.min(WINDOW_SIZE, total);
  const half = Math.floor(WINDOW_SIZE / 2);
  const maxStart = Math.max(0, total - WINDOW_SIZE);
  const start = Math.max(0, Math.min(current - half, maxStart));
  return Array.from({ length: count }, (_, offset) => start + offset);
}

export interface QuestionGridSlice {
  indices: number[];
  lead: boolean;
  trail: boolean;
}

/** The number of 30 px cells and 4 px gaps that fit one row of the grid. */
export function questionGridColumns(width: number): number {
  return Math.max(1, Math.floor((width + GAP) / (CELL_SIZE + GAP)));
}

/**
 * The 0-based indexes the capped grid shows before the full map opens. A quiz
 * within two rows is returned whole; past that, the slice follows the current
 * question and leaves a cell for each `…` it renders, so capped output never
 * exceeds two rows.
 */
export function questionGridSlice(
  current: number,
  total: number,
  columns: number,
): QuestionGridSlice {
  const safeColumns = Math.max(1, Math.floor(columns));
  const capacity = safeColumns * MAX_ROWS;
  if (total <= capacity) {
    return {
      indices: Array.from({ length: Math.max(0, total) }, (_, index) => index),
      lead: false,
      trail: false,
    };
  }

  const startFor = (count: number) =>
    Math.max(0, Math.min(current - Math.floor(count / 2), total - count));

  let count = capacity - 1;
  let start = startFor(count);
  let lead = start > 0;
  let trail = start + count < total;

  if (lead && trail) {
    count = capacity - 2;
    start = startFor(count);
    lead = start > 0;
    trail = start + count < total;
  }

  return {
    indices: Array.from({ length: Math.max(0, count) }, (_, offset) => start + offset),
    lead,
    trail,
  };
}
