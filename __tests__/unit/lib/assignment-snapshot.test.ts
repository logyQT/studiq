import { snapshotKeyFromJson } from '@studiq/server/lib/assignment-snapshot';
import { describe, expect, it } from 'vitest';

describe('snapshotKeyFromJson', () => {
  it('keeps only the string accepted spellings of a snapshot key', () => {
    expect(
      snapshotKeyFromJson({
        explanation: 'why',
        modelAnswer: null,
        correctOptionIds: ['o-1'],
        acceptedAnswers: ['dom', 7, null, 'house'],
      }),
    ).toEqual({
      explanation: 'why',
      modelAnswer: null,
      correctOptionIds: ['o-1'],
      acceptedAnswers: ['dom', 'house'],
    });
  });

  it('defaults accepted spellings to an empty list for a choice key', () => {
    expect(
      snapshotKeyFromJson({ explanation: 'why', correctOptionIds: ['o-1'] })?.acceptedAnswers,
    ).toEqual([]);
  });
});
