import { describe, expect, it } from 'vitest';
import {
  questionCellState,
  questionGridColumns,
  questionGridSlice,
  questionWindowSlice,
} from '@/components/quiz/question-map-helpers';

describe('questionWindowSlice', () => {
  it('centres five cells on the current question', () => {
    expect(questionWindowSlice(8, 80)).toEqual([6, 7, 8, 9, 10]);
  });

  it('clamps the window at the first and last question', () => {
    expect(questionWindowSlice(0, 80)).toEqual([0, 1, 2, 3, 4]);
    expect(questionWindowSlice(2, 80)).toEqual([0, 1, 2, 3, 4]);
    expect(questionWindowSlice(79, 80)).toEqual([75, 76, 77, 78, 79]);
    expect(questionWindowSlice(77, 80)).toEqual([75, 76, 77, 78, 79]);
  });

  it('returns every question when the quiz is shorter than the window', () => {
    expect(questionWindowSlice(1, 3)).toEqual([0, 1, 2]);
    expect(questionWindowSlice(0, 0)).toEqual([]);
  });
});

describe('questionGridColumns', () => {
  it('fits 30 px cells and 4 px gaps into the rendered width', () => {
    expect(questionGridColumns(480)).toBe(14);
    expect(questionGridColumns(768)).toBe(22);
  });
});

describe('questionGridSlice', () => {
  it('returns the whole grid when it fits in two rows', () => {
    const slice = questionGridSlice(5, 42, 21);

    expect(slice.indices).toHaveLength(42);
    expect(slice.indices[0]).toBe(0);
    expect(slice.indices[41]).toBe(41);
    expect(slice.lead).toBe(false);
    expect(slice.trail).toBe(false);
  });

  it('shows two rows with the last cell reserved for the trailing more button', () => {
    const slice = questionGridSlice(8, 80, 21);

    expect(slice.indices).toHaveLength(41);
    expect(slice.indices[0]).toBe(0);
    expect(slice.indices[40]).toBe(40);
    expect(slice.lead).toBe(false);
    expect(slice.trail).toBe(true);
    expect(slice.indices.length + 1).toBeLessThanOrEqual(21 * 2);
  });

  it('keeps the current question inside a middle slice with two more buttons', () => {
    const slice = questionGridSlice(39, 80, 21);

    expect(slice.indices).toHaveLength(40);
    expect(slice.indices[0]).toBe(19);
    expect(slice.indices[39]).toBe(58);
    expect(slice.lead).toBe(true);
    expect(slice.trail).toBe(true);
    expect(slice.indices).toContain(39);
    expect(slice.indices.length + 2).toBeLessThanOrEqual(21 * 2);
  });

  it('keeps the last questions visible with a leading more button', () => {
    const slice = questionGridSlice(79, 80, 21);

    expect(slice.indices).toHaveLength(41);
    expect(slice.indices[0]).toBe(39);
    expect(slice.indices[40]).toBe(79);
    expect(slice.lead).toBe(true);
    expect(slice.trail).toBe(false);
  });
});

describe('questionCellState', () => {
  it('lets answered win over passed, and reports the other two states', () => {
    expect(questionCellState(true, true)).toBe('answered');
    expect(questionCellState(true, false)).toBe('answered');
    expect(questionCellState(false, true)).toBe('passed');
    expect(questionCellState(false, false)).toBe('unanswered');
  });
});
