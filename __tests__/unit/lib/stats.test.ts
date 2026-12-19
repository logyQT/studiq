import { describe, expect, it } from 'vitest';
import {
  attemptScoreDisplay,
  formatScorePercent,
  hasTeacherActivity,
  orderedQuestionTypeEntries,
  parseTeacherStatsResponse,
  questionTypeMessageKey,
  summarizeWeeklyActivity,
  todayReviewCount,
  weeklyWindowStart,
} from '@/lib/stats';
import { firstRecorded, recordedAt } from '#test/mocks/recorded';

// Fixed clock so the window arithmetic is deterministic (2026-10-23 12:00 UTC).
const NOW = Date.parse('2026-10-23T12:00:00Z');
const day = (offset: number) => new Date(NOW - offset * 86_400_000).toISOString().slice(0, 10);

const row = (offset: number, reviews: number, correct: number) => ({
  date: day(offset),
  reviews_count: reviews,
  reviews_correct: correct,
  quizzes_count: 0,
  quizzes_score: 0,
  quizzes_total: 0,
});

describe('summarizeWeeklyActivity (#383)', () => {
  it('returns the same last-7-days counters for every chart range payload', () => {
    const week = [row(0, 5, 4)];
    const month = [...week, row(13, 8, 6)];
    const year = [...month, row(52, 20, 15), row(342, 3, 2)];

    expect(summarizeWeeklyActivity(week, NOW)).toEqual({ reviews: 5, correct: 4 });
    expect(summarizeWeeklyActivity(month, NOW)).toEqual({ reviews: 5, correct: 4 });
    expect(summarizeWeeklyActivity(year, NOW)).toEqual({ reviews: 5, correct: 4 });
  });

  it('includes the 7th day back and excludes the 8th', () => {
    const items = [row(7, 2, 1), row(8, 20, 20)];

    expect(summarizeWeeklyActivity(items, NOW)).toEqual({ reviews: 2, correct: 1 });
  });

  it('handles an empty or missing payload', () => {
    expect(summarizeWeeklyActivity([], NOW)).toEqual({ reviews: 0, correct: 0 });
    expect(summarizeWeeklyActivity(undefined, NOW)).toEqual({ reviews: 0, correct: 0 });
    expect(summarizeWeeklyActivity(null, NOW)).toEqual({ reviews: 0, correct: 0 });
  });
});

describe('weeklyWindowStart (#383)', () => {
  it('matches the server rolling range=7d boundary (UTC date)', () => {
    expect(weeklyWindowStart(NOW)).toBe('2026-10-16');
  });
});

describe('todayReviewCount (#918)', () => {
  it("counts today's reviews from the activity payload", () => {
    expect(todayReviewCount([row(0, 5, 4)], NOW)).toBe(5);
  });

  it('ignores a row from yesterday', () => {
    expect(todayReviewCount([row(0, 5, 4), row(1, 3, 2)], NOW)).toBe(5);
  });

  it('handles an empty or missing payload', () => {
    expect(todayReviewCount([], NOW)).toBe(0);
    expect(todayReviewCount(undefined, NOW)).toBe(0);
    expect(todayReviewCount(null, NOW)).toBe(0);
  });
});

const attempt = (overrides: Partial<Parameters<typeof attemptScoreDisplay>[0]>) => ({
  score: 0,
  total_questions: 0,
  total_points: null,
  gradable_questions: 0,
  is_assignment_attempt: false,
  assignment_id: null,
  ...overrides,
});

describe('attemptScoreDisplay (#321/#329/#619)', () => {
  it('scores a practice attempt against its closed questions, not total_questions', () => {
    // The issue's headline case: 2 of 2 closed questions is 100 %, even though
    // the attempt contained a third, open question (pre-#619 it said 67 %).
    expect(
      attemptScoreDisplay(attempt({ score: 2, total_questions: 3, gradable_questions: 2 })),
    ).toEqual({ kind: 'percent', percentage: 100 });
    expect(
      attemptScoreDisplay(attempt({ score: 2, total_questions: 4, gradable_questions: 3 })),
    ).toEqual({ kind: 'percent', percentage: 67 });
  });

  it('scores an assignment attempt against total_points and ignores gradable_questions', () => {
    expect(
      attemptScoreDisplay(
        attempt({
          score: 3,
          total_questions: 4,
          total_points: 5,
          gradable_questions: 2,
          is_assignment_attempt: true,
          assignment_id: 'assignment-1',
        }),
      ),
    ).toEqual({ kind: 'percent', percentage: 60 });
  });

  it('falls back to the question count when total_points is missing', () => {
    expect(
      attemptScoreDisplay(
        attempt({
          score: 2,
          total_questions: 3,
          total_points: null,
          gradable_questions: 1,
          is_assignment_attempt: true,
          assignment_id: 'assignment-1',
        }),
      ),
    ).toEqual({ kind: 'percent', percentage: 67 });
  });

  it('hides an assignment attempt whose assignment was deleted (#1141)', () => {
    // The marker survives `ON DELETE SET NULL`; no `show_results` does, so the
    // orphan fails closed instead of being scored as a practice quiz.
    expect(
      attemptScoreDisplay(
        attempt({
          score: 7,
          total_questions: 5,
          total_points: 10,
          gradable_questions: 5,
          is_assignment_attempt: true,
          assignment_id: null,
        }),
      ),
    ).toEqual({ kind: 'hidden' });
  });

  it('clamps a percentage above 100 (#1141)', () => {
    expect(
      attemptScoreDisplay(attempt({ score: 7, total_questions: 5, gradable_questions: 5 })),
    ).toEqual({ kind: 'percent', percentage: 100 });
    expect(
      attemptScoreDisplay(
        attempt({
          score: 7,
          total_questions: 5,
          total_points: 5,
          gradable_questions: 5,
          is_assignment_attempt: true,
          assignment_id: 'assignment-1',
        }),
      ),
    ).toEqual({ kind: 'percent', percentage: 100 });
  });

  it('renders a self-check state when a practice attempt has no closed question', () => {
    // Never 0 % and never a division by zero (#329).
    expect(
      attemptScoreDisplay(attempt({ score: 0, total_questions: 1, gradable_questions: 0 })),
    ).toEqual({ kind: 'self_check' });
  });

  it('withholds the percentage when the server withheld the score (#374)', () => {
    expect(
      attemptScoreDisplay(
        attempt({
          score: null,
          total_questions: 4,
          total_points: 4,
          gradable_questions: 2,
          is_assignment_attempt: true,
          assignment_id: 'assignment-1',
        }),
      ),
    ).toEqual({ kind: 'hidden' });
    expect(
      attemptScoreDisplay(attempt({ score: null, total_questions: 4, gradable_questions: 2 })),
    ).toEqual({ kind: 'hidden' });
  });

  it('keeps a genuine zero as 0 %', () => {
    expect(
      attemptScoreDisplay(attempt({ score: 0, total_questions: 2, gradable_questions: 2 })),
    ).toEqual({ kind: 'percent', percentage: 0 });
  });

  it('rounds to the nearest integer', () => {
    expect(
      attemptScoreDisplay(attempt({ score: 1, total_questions: 3, gradable_questions: 3 })),
    ).toEqual({ kind: 'percent', percentage: 33 });
    expect(
      attemptScoreDisplay(attempt({ score: 2, total_questions: 3, gradable_questions: 3 })),
    ).toEqual({ kind: 'percent', percentage: 67 });
  });
});

describe('formatScorePercent (#619)', () => {
  it('renders a dash when there is no result to show', () => {
    expect(formatScorePercent(null)).toBe('—');
    expect(formatScorePercent(undefined)).toBe('—');
  });

  it('renders a rounded percentage otherwise', () => {
    expect(formatScorePercent(0)).toBe('0%');
    expect(formatScorePercent(66.6)).toBe('67%');
    expect(formatScorePercent(100)).toBe('100%');
  });
});

const empty = () => ({
  summary: {
    activeStudents: { current: 0 },
    totalPractices: { current: 0 },
    totalQuizzes: { current: 0 },
  },
  dailyActivity: [
    { reviews: 0, activeStudents: 0 },
    { reviews: 0, activeStudents: 0 },
  ],
  students: [{ practices7d: 0, quizzes7d: 0 }],
});

describe('hasTeacherActivity (#209)', () => {
  type Data = ReturnType<typeof empty>;

  it('is false when every counter is zero', () => {
    expect(hasTeacherActivity(empty())).toBe(false);
  });

  it('ignores activeStudents: AI-token-only rows in user_daily_activity are not learning activity', () => {
    const data = empty();
    data.summary.activeStudents.current = 3;
    firstRecorded(data.dailyActivity).activeStudents = 3;
    recordedAt(data.dailyActivity, 1, 'the second day').activeStudents = 2;
    expect(hasTeacherActivity(data)).toBe(false);
  });

  it.each([
    ['summary.totalPractices', (d: Data) => (d.summary.totalPractices.current = 1)],
    ['summary.totalQuizzes', (d: Data) => (d.summary.totalQuizzes.current = 1)],
    ['chart reviews', (d: Data) => (recordedAt(d.dailyActivity, 1, 'the second day').reviews = 1)],
    ['student practices', (d: Data) => (firstRecorded(d.students).practices7d = 1)],
    ['student quizzes', (d: Data) => (firstRecorded(d.students).quizzes7d = 1)],
  ])('is true when only %s is non-zero', (_name, mutate) => {
    const data = empty();
    mutate(data);
    expect(hasTeacherActivity(data)).toBe(true);
  });
});

describe('questionTypeMessageKey', () => {
  it('maps spelling to its catalogue key and keeps the raw fallback for unknown types', () => {
    expect(questionTypeMessageKey('spelling')).toBe('question_type_spelling');
    expect(questionTypeMessageKey('multi_select')).toBe('multi select');
  });
});

describe('orderedQuestionTypeEntries (#200)', () => {
  it('keeps the product order regardless of object key order', () => {
    expect(orderedQuestionTypeEntries({ open: 3, true_false: 2, mcq: 4 })).toEqual([
      { key: 'mcq', count: 4 },
      { key: 'true_false', count: 2 },
      { key: 'open', count: 3 },
    ]);
  });

  it('appends unknown types alphabetically after the known ones', () => {
    expect(orderedQuestionTypeEntries({ multi_select: 3, mcq: 2, matching: 1 })).toEqual([
      { key: 'mcq', count: 2 },
      { key: 'matching', count: 1 },
      { key: 'multi_select', count: 3 },
    ]);
  });

  it('keeps zero counts and returns an empty list for an empty record', () => {
    expect(orderedQuestionTypeEntries({ open: 0 })).toEqual([{ key: 'open', count: 0 }]);
    expect(orderedQuestionTypeEntries({})).toEqual([]);
  });
});

const validTeacherStats = {
  totalQuestions: 10,
  totalFlashcards: 8,
  subject: { byType: { mcq: 4, true_false: 3, open: 3 } },
  bySubject: [{ subjectId: 'bank-his', subjectName: 'Historia', questionCount: 4 }],
};

describe('parseTeacherStatsResponse (#200)', () => {
  it('unwraps a successful envelope', () => {
    expect(parseTeacherStatsResponse({ success: true, data: validTeacherStats })).toEqual(
      validTeacherStats,
    );
  });

  it('accepts a raw payload, preserving the pre-envelope behaviour', () => {
    expect(parseTeacherStatsResponse(validTeacherStats)).toEqual(validTeacherStats);
  });

  it('rejects an error envelope instead of putting it in state', () => {
    expect(
      parseTeacherStatsResponse({
        success: false,
        statusCode: 500,
        error: 'INTERNAL_SERVER',
      }),
    ).toBeNull();
  });

  it('rejects a payload without subject.byType', () => {
    expect(
      parseTeacherStatsResponse({
        success: true,
        data: { totalQuestions: 10, totalFlashcards: 8 },
      }),
    ).toBeNull();
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'oops'],
    ['an empty object', {}],
    ['an empty data array', { success: true, data: [] }],
    ['a null data field', { success: true, data: null }],
  ])('rejects %s', (_name, body) => {
    expect(parseTeacherStatsResponse(body)).toBeNull();
  });
});
