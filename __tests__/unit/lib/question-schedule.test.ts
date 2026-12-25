import {
  compareForLearn,
  initialNewState,
  type LearnCandidate,
  newRemaining,
  type QuestionScheduleState,
  transition,
} from '@studiq/server/lib/question-schedule';
import { describe, expect, it } from 'vitest';

const NOW = new Date('2026-03-01T12:00:00.000Z');
const EARLIER = new Date('2026-02-01T12:00:00.000Z');

function daysAfterNow(days: number): Date {
  return new Date(NOW.getTime() + days * 86_400_000);
}

function answered(overrides: Partial<QuestionScheduleState> = {}): QuestionScheduleState {
  return {
    stage: 3,
    dueAt: EARLIER,
    questionVersion: 2,
    introducedAt: EARLIER,
    servedNewAt: EARLIER,
    lastAnsweredAt: EARLIER,
    lastWasCorrect: true,
    lapses: 2,
    lastWrongAt: EARLIER,
    ...overrides,
  };
}

const right = { correct: true, questionVersion: 2, now: NOW };
const wrong = { ...right, correct: false };

describe('transition', () => {
  it.each([
    [0, 1, 1],
    [1, 2, 3],
    [2, 3, 7],
    [3, 4, 14],
    [4, 5, 30],
    [5, 6, 60],
    [6, 6, 60],
  ])('moves a correct answer from stage %d to %d, due in %d days', (from, to, days) => {
    const next = transition(answered({ stage: from }), right);

    expect(next).toEqual({
      ...answered(),
      stage: to,
      dueAt: daysAfterNow(days),
      lastAnsweredAt: NOW,
    });
  });

  it('resets the stage on a wrong answer and counts the lapse', () => {
    expect(transition(answered(), wrong)).toEqual({
      ...answered(),
      stage: 0,
      dueAt: daysAfterNow(1),
      lastAnsweredAt: NOW,
      lastWasCorrect: false,
      lapses: 3,
      lastWrongAt: NOW,
    });
  });

  it('starts an absent row at stage 0, outside the daily budget', () => {
    expect(transition(null, right)).toEqual({
      stage: 1,
      dueAt: daysAfterNow(1),
      questionVersion: 2,
      introducedAt: NOW,
      servedNewAt: null,
      lastAnsweredAt: NOW,
      lastWasCorrect: true,
      lapses: 0,
      lastWrongAt: null,
    });
  });

  it('drops the history of an older question version, but not when it was met', () => {
    expect(transition(answered(), { ...right, questionVersion: 3 })).toEqual({
      stage: 1,
      dueAt: daysAfterNow(1),
      questionVersion: 3,
      introducedAt: EARLIER,
      servedNewAt: EARLIER,
      lastAnsweredAt: NOW,
      lastWasCorrect: true,
      lapses: 0,
      lastWrongAt: null,
    });
  });
});

describe('initialNewState', () => {
  it('is due now, served today and unanswered', () => {
    expect(initialNewState(4, NOW)).toEqual({
      stage: 0,
      dueAt: NOW,
      questionVersion: 4,
      introducedAt: NOW,
      servedNewAt: NOW,
      lastAnsweredAt: null,
      lastWasCorrect: null,
      lapses: 0,
      lastWrongAt: null,
    });
  });
});

function candidate(questionId: string, overrides: Partial<LearnCandidate> = {}): LearnCandidate {
  return {
    questionId,
    lastWasCorrect: true,
    lastWrongAt: null,
    lapses: 0,
    dueAt: NOW,
    ...overrides,
  };
}

describe('compareForLearn', () => {
  const missed = { lastWasCorrect: false, lastWrongAt: EARLIER };

  it('orders wrong, unanswered and correct rows, with the tie-breaks of each group', () => {
    const rows = [
      candidate('correct-later'),
      candidate('correct-b', { dueAt: EARLIER }),
      candidate('unanswered-later', { lastWasCorrect: null }),
      candidate('unanswered-older', { lastWasCorrect: null, dueAt: EARLIER }),
      candidate('wrong-older', { ...missed, lapses: 9 }),
      candidate('wrong-recent', { ...missed, lastWrongAt: NOW }),
      candidate('wrong-often', { ...missed, lapses: 10 }),
      candidate('correct-a', { dueAt: EARLIER }),
    ];

    expect(rows.toSorted(compareForLearn).map((row) => row.questionId)).toEqual([
      'wrong-recent',
      'wrong-often',
      'wrong-older',
      'unanswered-older',
      'unanswered-later',
      'correct-a',
      'correct-b',
      'correct-later',
    ]);
  });
});

describe('newRemaining', () => {
  it.each([
    [10, 3, 7],
    [10, 10, 0],
    [5, 8, 0],
  ])('leaves %d - %d of the daily budget as %d', (perDay, served, left) => {
    expect(newRemaining(perDay, served)).toBe(left);
  });
});
