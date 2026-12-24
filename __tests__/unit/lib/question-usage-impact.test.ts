import type { QuestionUsage } from '@studiq/server/models/question-usage.model';
import { describe, expect, it } from 'vitest';
import { bulkDeleteImpact } from '@/lib/question-usage-impact';

// #1333: the bulk delete dialog names the quizzes that use any of the selected questions.

const usage = (part: Partial<QuestionUsage>): QuestionUsage => ({
  quizzes: [],
  assignments: [],
  hiddenQuizzes: 0,
  hiddenAssignments: 0,
  ...part,
});
const quiz = { id: 'q-1', name: 'Quiz A' };
const run = { id: 'r-1', title: 'Run', status: 'published' as const };

describe('bulkDeleteImpact', () => {
  it('reports nothing for unused and unknown items', () => {
    expect(bulkDeleteImpact([usage({}), undefined])).toEqual({
      quizNames: [],
      hiddenQuizzes: false,
      assignments: false,
    });
  });

  it('names a quiz that holds several of the items once', () => {
    const other = { id: 'q-2', name: 'Quiz B' };
    expect(
      bulkDeleteImpact([usage({ quizzes: [quiz] }), usage({ quizzes: [quiz, other] })]).quizNames,
    ).toEqual(['Quiz A', 'Quiz B']);
  });

  it('keeps the hidden quizzes of one item when a later item has none', () => {
    expect(bulkDeleteImpact([usage({ hiddenQuizzes: 1 }), usage({})]).hiddenQuizzes).toBe(true);
  });

  it.each([usage({ assignments: [run] }), usage({ hiddenAssignments: 1 })])(
    'reports a run, named or hidden',
    (used) => {
      expect(bulkDeleteImpact([used, usage({})]).assignments).toBe(true);
    },
  );
});
