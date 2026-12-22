import {
  BatchPracticeSchema,
  CardStatsPageSchema,
  CompleteSessionSchema,
  FlashcardPracticeAggregateSchema,
  LogPracticeSchema,
  PracticeCardsPageSchema,
  PracticePrepareQuerySchema,
  PracticeStatsSummarySchema,
  ReviewLoadCountsSchema,
  SavePracticeBatchSchema,
} from '@studiq/server/models/flashcard-practice.model';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { describe, expect, it } from 'vitest';

describe('LogPracticeSchema', () => {
  it('passes with valid input', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: true,
    });
    expect(result.success).toBe(true);
  });

  it('passes with all optional fields', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: false,
      responseTimeMs: 1500,
      confidenceLevel: 4,
      sessionId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.success).toBe(true);
  });

  it('fails when wasCorrect is missing', () => {
    const result = LogPracticeSchema.safeParse({
      responseTimeMs: 1000,
    });
    expect(result.success).toBe(false);
  });

  it('fails when confidenceLevel is out of range', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: true,
      confidenceLevel: 6,
    });
    expect(result.success).toBe(false);
  });

  it('fails when confidenceLevel is zero', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: true,
      confidenceLevel: 0,
    });
    expect(result.success).toBe(false);
  });

  it('fails when responseTimeMs is negative', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: true,
      responseTimeMs: -100,
    });
    expect(result.success).toBe(false);
  });

  it('fails when sessionId is not a valid UUID', () => {
    const result = LogPracticeSchema.safeParse({
      wasCorrect: true,
      sessionId: 'not-a-uuid',
    });
    expect(result.success).toBe(false);
  });

  it('defaults mode to "review" when omitted (#617)', () => {
    const result = LogPracticeSchema.safeParse({ wasCorrect: true });
    expect(result.success).toBe(true);
    expect(result.data?.mode).toBe('review');
  });

  it('accepts the cram mode (#617)', () => {
    const result = LogPracticeSchema.safeParse({ wasCorrect: true, mode: 'cram' });
    expect(result.success).toBe(true);
    expect(result.data?.mode).toBe('cram');
  });

  it('rejects an unknown mode (#617)', () => {
    const result = LogPracticeSchema.safeParse({ wasCorrect: true, mode: 'bogus' });
    expect(result.success).toBe(false);
  });
});

const makeItems = (count: number) =>
  Array.from({ length: count }, () => ({
    flashcardId: '550e8400-e29b-41d4-a716-446655440000',
    wasCorrect: true,
  }));

describe('BatchPracticeSchema', () => {
  const items = [{ flashcardId: '550e8400-e29b-41d4-a716-446655440000', wasCorrect: true }];

  it('defaults mode to "review" when omitted (#617)', () => {
    const result = BatchPracticeSchema.safeParse({ items });
    expect(result.success).toBe(true);
    expect(result.data?.mode).toBe('review');
  });

  it('accepts the cram mode (#617)', () => {
    const result = BatchPracticeSchema.safeParse({ items, mode: 'cram' });
    expect(result.success).toBe(true);
    expect(result.data?.mode).toBe('cram');
  });

  it('rejects an unknown mode (#617)', () => {
    const result = BatchPracticeSchema.safeParse({ items, mode: 'bogus' });
    expect(result.success).toBe(false);
  });

  it('accepts 100 items and refuses 101 with TOO_MANY (#1865)', () => {
    expect(BatchPracticeSchema.safeParse({ items: makeItems(100) }).success).toBe(true);
    const over = BatchPracticeSchema.safeParse({ items: makeItems(101) });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.message).toBe(ValidationErrorCode.TOO_MANY);
  });
});

describe('SavePracticeBatchSchema (#1865)', () => {
  it('parses the result rows and defaults the rest position to null', () => {
    const result = SavePracticeBatchSchema.safeParse({
      results: [{ flashcardId: 'fc-1', isLeech: false, leechStage: 1, suspended: false }],
    });

    expect(result.success).toBe(true);
    expect(result.data?.results[0]?.leechRestUntil).toBeNull();
  });
});

describe('ReviewLoadCountsSchema (#1865)', () => {
  it('parses base/offset/count rows', () => {
    const result = ReviewLoadCountsSchema.safeParse([
      { base: '2026-01-10T00:00:00.000Z', offset: -1, count: 2 },
    ]);

    expect(result.success).toBe(true);
    expect(result.data?.[0]?.offset).toBe(-1);
  });
});

describe('CompleteSessionSchema durationMs', () => {
  const base = {
    sessionId: '00000000-0000-4000-8000-000000000001',
    startedAt: '2026-10-27T10:00:00.000Z',
    completedAt: '2026-10-27T10:10:00.000Z',
    cardsStudied: 5,
    cardsCorrect: 4,
    mode: 'review' as const,
  };

  it('accepts up to two hours', () => {
    expect(CompleteSessionSchema.safeParse({ ...base, durationMs: 7_200_000 }).success).toBe(true);
  });

  it('refuses an eight hour session: it cannot be stored', () => {
    expect(CompleteSessionSchema.safeParse({ ...base, durationMs: 28_800_000 }).success).toBe(
      false,
    );
  });
});

describe('PracticePrepareQuerySchema (#1865)', () => {
  const cursor = '550e8400-e29b-41d4-a716-446655440000';

  it('defaults the limit to 100 and accepts a uuid cursor', () => {
    const result = PracticePrepareQuerySchema.safeParse({ cursor });

    expect(result.success).toBe(true);
    expect(result.data?.limit).toBe(100);
    expect(result.data?.cursor).toBe(cursor);
  });

  it('refuses a limit below 1 or above 200', () => {
    expect(PracticePrepareQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(PracticePrepareQuerySchema.safeParse({ limit: 1 }).success).toBe(true);
    expect(PracticePrepareQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(PracticePrepareQuerySchema.safeParse({ limit: 200 }).success).toBe(true);
  });

  it('refuses a cursor that is not a uuid', () => {
    expect(PracticePrepareQuerySchema.safeParse({ cursor: 'not-a-uuid' }).success).toBe(false);
  });
});

describe('PracticeCardsPageSchema (#1865)', () => {
  it('accepts a page item with the prepare card shape', () => {
    const result = PracticeCardsPageSchema.safeParse({
      items: [
        {
          id: 'fc-1',
          front: 'F',
          back: 'B',
          createdAt: '2026-01-01T00:00:00Z',
          deckName: null,
          topicNames: ['T'],
          reviewState: { easinessFactor: 2.5 },
        },
      ],
      nextCursor: 'fc-1',
      hasMore: true,
    });

    expect(result.success).toBe(true);
    expect(result.data?.items).toHaveLength(1);
  });

  it('defaults missing optional fields', () => {
    const result = PracticeCardsPageSchema.safeParse({
      items: [{ id: 'fc-1', front: 'F', back: 'B' }],
    });

    expect(result.success).toBe(true);
    expect(result.data?.items[0]).toMatchObject({
      createdAt: null,
      deckName: null,
      topicNames: [],
      reviewState: null,
    });
    expect(result.data?.hasMore).toBe(false);
    expect(result.data?.nextCursor).toBeNull();
  });
});

describe('CardStatsPageSchema (#1865)', () => {
  const item = {
    id: 'fc-1',
    front: 'F',
    back: 'B',
    state: 'review',
    totalAttempts: 1050,
    correctRate: 67,
    isLeech: false,
    suspended: false,
    leechStage: 0,
    mistakeCount: 350,
  };

  it('accepts a full card stats item and fills nullable defaults', () => {
    const result = CardStatsPageSchema.safeParse({ items: [item], hasMore: true });

    expect(result.success).toBe(true);
    expect(result.data?.items[0]).toMatchObject({
      createdAt: null,
      lastPracticedAt: null,
      easinessFactor: null,
      intervalValue: null,
      intervalUnit: null,
      nextReviewAt: null,
      repetitions: null,
      leechRestUntil: null,
      learningStep: null,
      totalAttempts: 1050,
      mistakeCount: 350,
    });
    expect(result.data?.hasMore).toBe(true);
  });

  it('accepts only minutes or days as the interval unit', () => {
    expect(
      CardStatsPageSchema.safeParse({
        items: [
          { ...item, intervalUnit: 'minutes' },
          { ...item, intervalUnit: 'days' },
        ],
      }).success,
    ).toBe(true);
    expect(
      CardStatsPageSchema.safeParse({ items: [{ ...item, intervalUnit: 'weeks' }] }).success,
    ).toBe(false);
  });

  it('defaults an empty page payload', () => {
    const result = CardStatsPageSchema.safeParse({});
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ items: [], hasMore: false });
  });
});

describe('PracticeStatsSummarySchema (#1865)', () => {
  it('parses the four aggregate fields', () => {
    const summary = {
      totalPracticed: 1051,
      totalDue: 601,
      totalCardsReviewed: 1002,
      averageEasinessFactor: 2.51,
    };
    const result = PracticeStatsSummarySchema.safeParse(summary);
    expect(result.success).toBe(true);
    expect(result.data).toEqual(summary);
  });

  it('rejects a payload with a missing field', () => {
    expect(PracticeStatsSummarySchema.safeParse({ totalPracticed: 1, totalDue: 1 }).success).toBe(
      false,
    );
  });
});

describe('FlashcardPracticeAggregateSchema (#1865)', () => {
  it('parses the attempt aggregate', () => {
    const result = FlashcardPracticeAggregateSchema.safeParse({
      totalAttempts: 1050,
      correctAttempts: 700,
      responseTimeMsSum: 2_100_000,
    });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      totalAttempts: 1050,
      correctAttempts: 700,
      responseTimeMsSum: 2_100_000,
    });
  });

  it('rejects a payload with a string count', () => {
    expect(
      FlashcardPracticeAggregateSchema.safeParse({
        totalAttempts: '1050',
        correctAttempts: 700,
        responseTimeMsSum: 2_100_000,
      }).success,
    ).toBe(false);
  });
});
