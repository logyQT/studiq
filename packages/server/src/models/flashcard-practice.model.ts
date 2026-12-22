import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';
import type { IntervalUnit } from './flashcard-spaced-repetition.model';

/**
 * Request-level study mode (#617). Cram is side-effect-free, so the service has
 * to be told the mode instead of inferring it from the client's UI state.
 * Omitted → `'review'`, which keeps every pre-#617 caller byte-compatible.
 */
const PracticeModeSchema = z
  .enum(['review', 'cram'], { error: ValidationErrorCode.INVALID_INPUT })
  .default('review');

export const ResetProgressSchema = registry.register(
  'ResetFlashcardProgressRequest',
  z.object({ deckId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }) }),
);

export const LogPracticeSchema = registry.register(
  'LogFlashcardPracticeRequest',
  z.object({
    wasCorrect: z.boolean({ error: ValidationErrorCode.REQUIRED }),
    responseTimeMs: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .positive({ error: ValidationErrorCode.POSITIVE_NUMBER })
      .optional(),
    confidenceLevel: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(1, { error: ValidationErrorCode.TOO_SMALL })
      .max(5, { error: ValidationErrorCode.TOO_BIG })
      .optional(),
    sessionId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
    mode: PracticeModeSchema,
  }),
);

export const BatchPracticeItemSchema = registry.register(
  'BatchPracticeItem',
  z.object({
    flashcardId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }),
    wasCorrect: z.boolean({ error: ValidationErrorCode.REQUIRED }),
    confidenceLevel: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(1, { error: ValidationErrorCode.TOO_SMALL })
      .max(5, { error: ValidationErrorCode.TOO_BIG })
      .optional(),
    sessionId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
  }),
);

export const BatchPracticeSchema = registry.register(
  'BatchFlashcardPracticeRequest',
  z.object({
    items: z
      .array(BatchPracticeItemSchema)
      .min(1, { error: ValidationErrorCode.TOO_FEW })
      .max(100, { error: ValidationErrorCode.TOO_MANY }),
    mode: PracticeModeSchema,
  }),
);

export const CompleteSessionSchema = registry.register(
  'CompleteSessionRequest',
  z.object({
    sessionId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }),
    startedAt: z
      .string({ error: ValidationErrorCode.REQUIRED })
      .datetime({ error: ValidationErrorCode.INVALID_INPUT }),
    completedAt: z
      .string({ error: ValidationErrorCode.REQUIRED })
      .datetime({ error: ValidationErrorCode.INVALID_INPUT }),
    durationMs: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .positive({ error: ValidationErrorCode.POSITIVE_NUMBER })
      // Two hours, the same cap the statistics apply: a longer session cannot be stored at all.
      .max(7_200_000, { error: ValidationErrorCode.TOO_BIG }),
    cardsStudied: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(0, { error: ValidationErrorCode.TOO_SMALL }),
    cardsCorrect: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(0, { error: ValidationErrorCode.TOO_SMALL }),
    deckIds: z.array(z.uuid({ error: ValidationErrorCode.UUID_INVALID })).optional(),
    mode: z.enum(['review', 'cram', 'quick'], { error: ValidationErrorCode.INVALID_INPUT }),
  }),
);

export type PracticeMode = z.infer<typeof PracticeModeSchema>;
export type BatchPracticeInput = z.infer<typeof BatchPracticeSchema>;
export type CompleteSessionInput = z.infer<typeof CompleteSessionSchema>;

/** One card's outcome of a batch write; the client keys its leech dialog off these. */
export interface BatchPracticeResultItem {
  flashcardId: string;
  isLeech: boolean;
  /** The stage this write produced: 0–3 (3 = suspended). */
  leechStage: number;
  leechRestUntil: string | null;
  suspended: boolean;
}

/** One result row of `save_practice_batch` (a `json` column). */
export const BatchPracticeResultItemSchema = z.object({
  flashcardId: z.string(),
  isLeech: z.boolean(),
  leechStage: z.number(),
  leechRestUntil: z.string().nullish().default(null),
  suspended: z.boolean(),
});

/** Payload of `save_practice_batch`: one result per eligible input item, in input order. */
export const SavePracticeBatchSchema = z.object({
  results: z.array(BatchPracticeResultItemSchema).default([]),
});

export type SavePracticeBatchPayload = z.infer<typeof SavePracticeBatchSchema>;

/** One nonzero or zero bucket of `get_review_load_counts`. */
export const ReviewLoadCountSchema = z.object({
  base: z.string(),
  offset: z.number(),
  count: z.number(),
});

/** Payload of `get_review_load_counts`: one row per base and offset in the fuzz window. */
export const ReviewLoadCountsSchema = z.array(ReviewLoadCountSchema);

export type ReviewLoadCount = z.infer<typeof ReviewLoadCountSchema>;
/**
 * Payload of `get_due_breakdown` (a `json` column from PostgREST's point of view).
 * `byTopic`/`byDeck` default to `[]` so a partial payload still parses.
 */
export const DueBreakdownSchema = z.object({
  total: z.number(),
  nextReviewAt: z.string().nullish().default(null),
  byTopic: z.array(z.object({ topic_id: z.string(), count: z.number() })).default([]),
  byDeck: z.array(z.object({ deck_id: z.string(), count: z.number() })).default([]),
});

export type DueBreakdownResponse = z.infer<typeof DueBreakdownSchema>;

export interface CardStatsItem {
  id: string;
  front: string;
  back: string;
  createdAt: string | null;
  /** One of `new`, `learning`, `review`, `relearning`, `leech`; open-ended because the DB column is free-form. */
  state: string;
  totalAttempts: number;
  correctRate: number;
  lastPracticedAt: string | null;
  easinessFactor: number | null;
  /** Interval magnitude; the unit is recorded in `intervalUnit`. */
  intervalValue: number | null;
  /** Minutes for learning/relearning steps, days for review intervals. */
  intervalUnit: IntervalUnit | null;
  nextReviewAt: string | null;
  repetitions: number | null;
  isLeech: boolean;
  /** Per-user suspension flag; independent of `state`, which stays `leech` for a leech. */
  suspended: boolean;
  /** 0 = never leeched, 1 = 7-day rest, 2 = 30-day rest, 3 = suspended. */
  leechStage: number;
  /** End of the active leech rest; NULL when no rest is active. */
  leechRestUntil: string | null;
  learningStep: number | null;
  /** Every `was_correct = false` answer in the practice log („Pomyłki”). */
  mistakeCount: number;
}

export interface FlashcardRow {
  id: string;
  front: string;
  back: string;
  created_at: string;
  deck_id?: string | null;
  deck_name?: string | null;
  flashcard_topic_assignments?: Array<{
    topic_id: string;
    topics?: Array<{ name: string }>;
  }>;
}

/** One card of `get_due_flashcards` (also a `json` column). */
export const DueFlashcardItemSchema = z.object({
  id: z.string(),
  front: z.string(),
  back: z.string(),
  createdAt: z.string().nullish().default(null),
  reviewState: z.record(z.string(), z.unknown()).nullish().default(null),
  deckName: z.string().nullish().default(null),
  topicNames: z.array(z.string()).default([]),
});

export type DueFlashcardItem = z.infer<typeof DueFlashcardItemSchema>;

/** The whole `get_due_flashcards` payload: an array of due/new cards. */
export const DueFlashcardItemsSchema = z.array(DueFlashcardItemSchema);

/** Payload of `get_practice_state_breakdown`. */
export const StateBreakdownSchema = z.object({
  totalCards: z.number(),
  neverPracticed: z.number(),
  learning: z.number(),
  review: z.number(),
  relearning: z.number(),
  leeched: z.number(),
  /** Suspended cards; counted here once and excluded from the four buckets above. */
  suspended: z.number(),
  /** Cards with ≥1 practice attempt — whole accessible collection, never state-filtered. */
  practicedCards: z.number(),
  /** Mean of per-card correct rates, 0–100 (0 when nothing practiced). */
  averageAccuracy: z.number(),
  /** Mean easiness factor over reviewed cards (0 when none). */
  averageEasinessFactor: z.number(),
});

export interface StateBreakdown {
  totalCards: number;
  neverPracticed: number;
  learning: number;
  review: number;
  relearning: number;
  leeched: number;
  /** Suspended cards; counted here once and excluded from the four buckets above. */
  suspended: number;
  /** Cards with ≥1 practice attempt — whole accessible collection, never state-filtered. */
  practicedCards: number;
  /** Mean of per-card correct rates, 0–100 (0 when nothing practiced). */
  averageAccuracy: number;
  /** Mean easiness factor over reviewed cards (0 when none). */
  averageEasinessFactor: number;
}

export interface CardStatsResponse {
  items: CardStatsItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** One card row of `get_card_stats_page` (a `json` column). */
export const CardStatsItemSchema = z.object({
  id: z.string(),
  front: z.string(),
  back: z.string(),
  createdAt: z.string().nullish().default(null),
  state: z.string(),
  totalAttempts: z.number(),
  correctRate: z.number(),
  lastPracticedAt: z.string().nullish().default(null),
  easinessFactor: z.number().nullish().default(null),
  intervalValue: z.number().nullish().default(null),
  intervalUnit: z.enum(['minutes', 'days']).nullish().default(null),
  nextReviewAt: z.string().nullish().default(null),
  repetitions: z.number().nullish().default(null),
  isLeech: z.boolean(),
  suspended: z.boolean(),
  leechStage: z.number(),
  leechRestUntil: z.string().nullish().default(null),
  learningStep: z.number().nullish().default(null),
  mistakeCount: z.number(),
});

/** One keyset page of `get_card_stats_page`. */
export const CardStatsPageSchema = z.object({
  items: z.array(CardStatsItemSchema).default([]),
  hasMore: z.boolean().default(false),
});

export type CardStatsPage = z.infer<typeof CardStatsPageSchema>;

/** Payload of `get_practice_stats_summary`. */
export const PracticeStatsSummarySchema = z.object({
  totalPracticed: z.number(),
  totalDue: z.number(),
  totalCardsReviewed: z.number(),
  averageEasinessFactor: z.number(),
});

export type PracticeStatsSummary = z.infer<typeof PracticeStatsSummarySchema>;

/** Payload of `get_flashcard_practice_aggregate`. */
export const FlashcardPracticeAggregateSchema = z.object({
  totalAttempts: z.number(),
  correctAttempts: z.number(),
  responseTimeMsSum: z.number(),
});

export type FlashcardPracticeAggregate = z.infer<typeof FlashcardPracticeAggregateSchema>;

/** One card of `get_practice_cards_page` (also a `json` column). */
export const PracticeCardSchema = registry.register(
  'PracticeCard',
  z.object({
    id: z.string(),
    front: z.string(),
    back: z.string(),
    createdAt: z.string().nullish().default(null),
    deckName: z.string().nullish().default(null),
    topicNames: z.array(z.string()).default([]),
    reviewState: z.record(z.string(), z.unknown()).nullish().default(null),
  }),
);

export type PracticeCard = z.infer<typeof PracticeCardSchema>;

/** One keyset page of `get_practice_cards_page`. */
export const PracticeCardsPageSchema = z.object({
  items: z.array(PracticeCardSchema).default([]),
  nextCursor: z.string().nullish().default(null),
  hasMore: z.boolean().default(false),
});

export type PracticeCardsPage = z.infer<typeof PracticeCardsPageSchema>;

export const PracticePrepareQuerySchema = registry.register(
  'PracticePrepareQuery',
  z.object({
    deckIds: z.array(z.uuid({ error: ValidationErrorCode.UUID_INVALID })).optional(),
    topicIds: z.array(z.uuid({ error: ValidationErrorCode.UUID_INVALID })).optional(),
    cursor: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
    limit: z.coerce
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(1, { error: ValidationErrorCode.TOO_SMALL })
      .max(200, { error: ValidationErrorCode.TOO_BIG })
      .optional()
      .default(100),
  }),
);

export type PracticePrepareQuery = z.infer<typeof PracticePrepareQuerySchema>;
