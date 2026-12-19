import type { RequestContext } from '@studiq/authz';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { warn } from '@studiq/server/lib/log';
import {
  accessibleFilter,
  buildQueryFilter,
  Permission,
  type QueryFilter,
} from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { applyAccessFilter, pickDefined } from '@studiq/server/lib/query-list';
import { idChunks } from '@studiq/server/lib/id-chunks';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { flashcardService } from '@studiq/server/services/flashcard.service';
import {
  type BatchPracticeInput,
  type CardStatsPage,
  CardStatsPageSchema,
  type CardStatsItem,
  type CompleteSessionInput,
  DueBreakdownSchema,
  type DueBreakdownResponse,
  DueFlashcardItemsSchema,
  type DueFlashcardItem,
  FlashcardPracticeAggregateSchema,
  type FlashcardPracticeAggregate,
  type PracticeMode,
  PracticeCardsPageSchema,
  type PracticeCardsPage,
  PracticeStatsSummarySchema,
  type PracticeStatsSummary,
  ReviewLoadCountsSchema,
  type ReviewLoadCount,
  SavePracticeBatchSchema,
  type StateBreakdown,
  StateBreakdownSchema,
} from '@studiq/server/models/flashcard-practice.model';
import type { Rating } from '@studiq/server/models/flashcard-spaced-repetition.model';
import {
  flashcardSpacedRepetitionService,
  LEECH_REST_DAYS,
  toLearningState,
} from '@studiq/server/services/flashcard-spaced-repetition.service';
import type { UpdateStudySettingsInput } from '@studiq/server/models/study-settings.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readColumn } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import type { Database, Json } from '../types/database';

/** Clamp a caller-supplied confidence to the SRS rating scale (1–4). */
function toRating(value: number): Rating {
  if (value <= 1) return 1;
  if (value < 3) return 2;
  if (value < 4) return 3;
  return 4;
}

/** Sort text of a column value: scalars stringify, anything else sorts as empty. */
function sortText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/**
 * `supabase.rpc` types every `RETURNS json` function as the generated `Json`
 * union, which erases the payload shape the SQL function actually returns. The
 * schemas in `flashcard-practice.model` describe that shape, so each payload is
 * validated here; an unparsable one falls back instead of leaking a cast.
 */
function parseRpcJson<T>(schema: z.ZodType<T>, value: Json, fallback: T): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    warn('flashcard practice RPC payload failed validation');
    return fallback;
  }
  return parsed.data;
}

/** Zero envelope for `getDueBreakdown`/`getDueCount` when the RPC returns nothing usable. */
const EMPTY_DUE_BREAKDOWN: DueBreakdownResponse = {
  total: 0,
  nextReviewAt: null,
  byTopic: [],
  byDeck: [],
};

/** Zero envelope for `getStateBreakdown` when the call is impossible or the RPC fails. */
const EMPTY_STATE_BREAKDOWN: StateBreakdown = {
  totalCards: 0,
  neverPracticed: 0,
  learning: 0,
  review: 0,
  relearning: 0,
  leeched: 0,
  suspended: 0,
  practicedCards: 0,
  averageAccuracy: 0,
  averageEasinessFactor: 0,
};

/** The columns of `user_study_settings` this service reads. */
type StudySettingsRow = {
  learning_steps: number[];
  new_cards_per_day: number;
  new_cards_introduced: number;
  daily_review_goal: number;
  leech_threshold: number;
  daily_reset_date: string;
  show_rating_hints: boolean;
};

/** The columns of `flashcard_review_state` this service reads. */
type ReviewStateRow = {
  flashcard_id?: string;
  /** Free-form `text` column; narrowed to `LearningState` at the SRS boundary. */
  learning_state: string;
  learning_step: number;
  easiness_factor: number;
  interval_days: number;
  repetitions: number;
  sm2_lapse_count: number;
  is_leech: boolean;
  leech_stage: number;
  leech_rest_until: string | null;
  next_review_at: string;
};

/** Defaults for a card with no review state yet; the planner reads them as a virtual row. */
const EMPTY_REVIEW_STATE: ReviewStateRow = {
  learning_state: 'new',
  learning_step: 0,
  easiness_factor: 2.5,
  interval_days: 0,
  repetitions: 0,
  sm2_lapse_count: 0,
  is_leech: false,
  leech_stage: 0,
  leech_rest_until: null,
  next_review_at: '',
};

/** The pure SM-2/leech plan one rating produces from the current state. */
export interface ReviewStatePlan {
  easinessFactor: number;
  intervalDays: number;
  intervalUnit: string;
  repetitions: number;
  nextReviewAt: Date;
  lastReviewedAt: string;
  lastQuality: number;
  learningState: string;
  learningStep: number;
  lapseCount: number;
  isLeech: boolean;
  leechStage: number;
  leechRestUntil: string | null;
  suspend: boolean;
  isNew: boolean;
  fuzzRangeDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Offset rounding shared by the SQL RPC and the in-memory batch count map. */
function roundedDayOffset(target: Date, base: Date): number {
  return Math.floor((target.getTime() - base.getTime()) / DAY_MS + 0.5);
}

/**
 * Pure SM-2/leech planner (`log` and `batch` both use it): computes the exact
 * schedule write from the existing row, settings, rating and current time.
 * Load balancing chooses the final `nextReviewAt` afterwards.
 */
export function planReviewState(input: {
  existing: ReviewStateRow | null;
  settings: Pick<StudySettingsRow, 'learning_steps' | 'leech_threshold'>;
  rating: Rating;
  now: Date;
}): ReviewStatePlan {
  const { existing, settings, rating, now } = input;
  const state = existing ? existing : EMPTY_REVIEW_STATE;

  const result = flashcardSpacedRepetitionService.calculateNextReview({
    learningState: toLearningState(state.learning_state),
    currentStep: state.learning_step,
    learningSteps: settings.learning_steps,
    rating,
    easinessFactor: state.easiness_factor,
    interval: state.interval_days,
    repetitions: state.repetitions,
    lapseCount: state.sm2_lapse_count,
    leechThreshold: settings.leech_threshold,
  });

  const quality = flashcardSpacedRepetitionService.mapToQuality(rating);

  // Only a *new* lapse at or past the threshold advances the ladder. A correct
  // review must leave both the stage and the rest untouched, and a rescheduled
  // review of an already-leeched card must not advance it again (#1063).
  const existingStage = state.leech_stage;
  const lapseIncreased = result.lapseCount > state.sm2_lapse_count;
  const advanced = lapseIncreased && result.lapseCount >= settings.leech_threshold;
  const leechStage = advanced ? Math.min(existingStage + 1, 3) : existingStage;

  let leechRestUntil: string | null = state.leech_rest_until;
  if (advanced) {
    if (leechStage === 1) leechRestUntil = addDays(now, LEECH_REST_DAYS[0]).toISOString();
    else if (leechStage === 2) leechRestUntil = addDays(now, LEECH_REST_DAYS[1]).toISOString();
    // Stage 3 is an indefinite suspension: no rest date, the exclusion row does the work.
    else leechRestUntil = null;
  }

  const fuzzRangeDays =
    result.learningState === 'review'
      ? flashcardSpacedRepetitionService.getFuzzRangeDays(result.newInterval)
      : 0;

  return {
    easinessFactor: result.newEasinessFactor,
    intervalDays: result.newInterval,
    intervalUnit: result.intervalUnit,
    repetitions: result.newRepetitions,
    nextReviewAt: result.nextReviewAt,
    lastReviewedAt: now.toISOString(),
    lastQuality: quality,
    learningState: result.learningState,
    learningStep: result.learningStep,
    lapseCount: result.lapseCount,
    isLeech: result.isLeech,
    leechStage,
    leechRestUntil,
    suspend: advanced && leechStage === 3,
    isNew: existing === null,
    fuzzRangeDays,
  };
}

/** Picks the least-loaded offset in `-fuzz..fuzz`, ties broken toward the base date. */
export function chooseLoadBalancedOffset(
  countsByOffset: ReadonlyMap<number, number>,
  fuzzRangeDays: number,
): number {
  let bestOffset = 0;
  const initialCount = countsByOffset.get(0);
  let bestCount = initialCount === undefined ? 0 : initialCount;
  let bestAbs = 0;
  for (let offset = -fuzzRangeDays; offset <= fuzzRangeDays; offset++) {
    const rawCount = countsByOffset.get(offset);
    const count = rawCount === undefined ? 0 : rawCount;
    const abs = Math.abs(offset);
    if (count < bestCount || (count === bestCount && abs < bestAbs)) {
      bestCount = count;
      bestOffset = offset;
      bestAbs = abs;
    }
  }
  return bestOffset;
}

/** Offset counts for one base date, keyed by the base instant (ms). */
type LoadCountMap = Map<number, Map<number, number>>;

function toLoadCountMap(rows: readonly ReviewLoadCount[]): LoadCountMap {
  const map: LoadCountMap = new Map();
  for (const row of rows) {
    const baseMs = new Date(row.base).getTime();
    if (!Number.isFinite(baseMs)) continue;
    let offsets = map.get(baseMs);
    if (!offsets) {
      offsets = new Map();
      map.set(baseMs, offsets);
    }
    offsets.set(row.offset, row.count);
  }
  return map;
}

function planToReviewStateRow(plan: ReviewStatePlan): ReviewStateRow {
  return {
    learning_state: plan.learningState,
    learning_step: plan.learningStep,
    easiness_factor: plan.easinessFactor,
    interval_days: plan.intervalDays,
    repetitions: plan.repetitions,
    sm2_lapse_count: plan.lapseCount,
    is_leech: plan.isLeech,
    leech_stage: plan.leechStage,
    leech_rest_until: plan.leechRestUntil,
    next_review_at: plan.nextReviewAt.toISOString(),
  };
}

/** The schedule column values a planned rating writes; `log` and `batch` share them. */
function reviewStateFields(plan: ReviewStatePlan, nextReviewAt: string) {
  return {
    easiness_factor: plan.easinessFactor,
    interval_days: plan.intervalDays,
    interval_unit: plan.intervalUnit,
    repetitions: plan.repetitions,
    next_review_at: nextReviewAt,
    last_reviewed_at: plan.lastReviewedAt,
    last_quality: plan.lastQuality,
    learning_state: plan.learningState,
    learning_step: plan.learningStep,
    sm2_lapse_count: plan.lapseCount,
    is_leech: plan.isLeech,
    leech_stage: plan.leechStage,
    leech_rest_until: plan.leechRestUntil,
  };
}

type BatchReviewStateRow = {
  flashcard_id: string;
  easiness_factor: number;
  interval_days: number;
  interval_unit: string;
  repetitions: number;
  next_review_at: string;
  last_reviewed_at: string;
  last_quality: number;
  learning_state: string;
  learning_step: number;
  sm2_lapse_count: number;
  is_leech: boolean;
  leech_stage: number;
  leech_rest_until: string | null;
  is_new: boolean;
  suspend: boolean;
};

/**
 * Adjusts the in-memory load-balance counts for one review-state write, so a
 * later item in the same batch sees the earlier item's scheduled date exactly
 * as a sequential write would have left it.
 */
export function adjustLoadCount(
  offsets: Map<number, number>,
  base: Date,
  scheduledAt: string | null | undefined,
  maxFuzz: number,
  delta: number,
): void {
  if (!scheduledAt) return;
  const at = new Date(scheduledAt);
  const diffMs = at.getTime() - base.getTime();
  if (!Number.isFinite(diffMs)) return;
  if (diffMs < -maxFuzz * DAY_MS || diffMs >= (maxFuzz + 1) * DAY_MS) return;
  const offset = roundedDayOffset(at, base);
  if (offset < -maxFuzz || offset > maxFuzz) return;
  const current = offsets.get(offset);
  offsets.set(offset, (current === undefined ? 0 : current) + delta);
}

/**
 * PostgREST returns at most `max_rows` rows in one response (`supabase/config.toml`),
 * so the scoped card set is read page by page; one read silently truncates at 1,000.
 */
const CARD_ID_PAGE = 1000;

/** Zero page for `getCardsForPractice` when the RPC returns nothing usable. */
const EMPTY_PRACTICE_CARDS_PAGE: PracticeCardsPage = {
  items: [],
  nextCursor: null,
  hasMore: false,
};

/** Zero envelope for `getStatsAll` when the filter is impossible or the RPC fails. */
const EMPTY_STATS_SUMMARY: PracticeStatsSummary = {
  totalPracticed: 0,
  totalDue: 0,
  totalCardsReviewed: 0,
  averageEasinessFactor: 0,
};

/** Zero payload for `get_card_stats_page` when the RPC returns nothing usable. */
const EMPTY_CARD_STATS_PAYLOAD: CardStatsPage = {
  items: [],
  hasMore: false,
};

/** Zero page for `getAllCardStats` when the filter is impossible or the RPC fails. */
const EMPTY_CARD_STATS_PAGE = { items: [], nextCursor: null, hasMore: false };

/** Zero aggregate for `getStatsForFlashcard` when the RPC returns nothing usable. */
const EMPTY_PRACTICE_AGGREGATE: FlashcardPracticeAggregate = {
  totalAttempts: 0,
  correctAttempts: 0,
  responseTimeMsSum: 0,
};

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export class FlashcardPracticeService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async log(
    flashcardId: string,
    wasCorrect: boolean,
    ctx: RequestContext,
    responseTimeMs?: number,
    confidenceLevel?: number,
    sessionId?: string,
    mode: PracticeMode = 'review',
  ): Promise<ServiceResult<unknown>> {
    // Cram is side-effect-free (#606/#617): no flashcard_practice row, no
    // flashcard_review_state write, no new_cards_introduced bump — therefore no
    // user_daily_activity trigger either. Session history is recorded by
    // completeSession() (flashcard_study_sessions.mode = 'cram').
    if (mode === 'cram') return success({ practice: null, reviewState: null });

    // The practice row and the echoed payload name the card, so the card has to
    // be readable in the active scope: the personal scope accepts no org card
    // (#1785). A failed read is not a hidden card: it fails the write (#1805).
    const refused = await this.assertCardVisible(flashcardId, ctx);
    if (refused) return refused;

    const supabase = await this.clientFactory();

    const { data: practice, error } = await supabase
      .from('flashcard_practice')
      .insert({
        user_id: ctx.userId,
        flashcard_id: flashcardId,
        was_correct: wasCorrect,
        response_time_ms: responseTimeMs ?? null,
        confidence_level: confidenceLevel ?? null,
        session_id: sessionId ?? null,
      })
      .select()
      .single();

    if (error) return toDbFailure(error);

    const reviewStateResult = await this.upsertReviewState(
      flashcardId,
      wasCorrect,
      confidenceLevel,
      ctx,
    );
    if (!reviewStateResult.success) return reviewStateResult;

    return success({
      practice,
      reviewState: reviewStateResult.data,
    });
  }

  /**
   * Makes the caller's cards of a deck new again (#1345): their schedule rows are removed and
   * the answer log stays, so the statistics keep the history. A leech suspension is lifted,
   * because a suspended card never comes back as new. A manual suspension stays.
   */
  async resetProgress(
    deckId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<{ reset: number; resumed: number }>> {
    const cardIds = await this.getMatchingFlashcardIds(ctx, { deckIds: [deckId] });
    const supabase = await this.clientFactory();

    let reset = 0;
    let resumed = 0;
    for (const ids of idChunks(cardIds)) {
      const { count, error } = await supabase
        .from('flashcard_review_state')
        .delete({ count: 'exact' })
        .eq('user_id', ctx.userId)
        .in('flashcard_id', ids);
      if (error) return toDbFailure(error);
      reset += count ?? 0;

      const suspensions = await supabase
        .from('suspended_cards')
        .delete({ count: 'exact' })
        .eq('user_id', ctx.userId)
        .eq('reason', 'leech')
        .in('flashcard_id', ids);
      if (suspensions.error) return toDbFailure(suspensions.error);
      resumed += suspensions.count ?? 0;
    }

    return success({ reset, resumed });
  }

  async batch(data: BatchPracticeInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    // Cram performs zero DB statements (#606/#617) — stronger than "skip the
    // schedule write", and it makes the "no practice row / no review-state row /
    // no daily-budget burn" acceptance true by construction, not by filtering.
    if (data.mode === 'cram') return success({ success: true, results: [] });

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success({ success: true, results: [] });
    const scope = resolveScopeFilter(filter, ctx);

    const supabase = await this.clientFactory();

    const settingsResult = await this.resetDailyIfNeeded(ctx);
    if (!settingsResult.success) return settingsResult;
    const settings = settingsResult.data;

    // One bounded read for the readable item ids, so a dropped card's plan does
    // not move a later item's load-balanced date (the save RPC drops the same set).
    const uniqueIds = [...new Set(data.items.map((item) => item.flashcardId))];
    const visibleFilter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(visibleFilter)) return success({ success: true, results: [] });
    const { data: cardRows, error: cardError } = await applyAccessFilter(
      supabase.from('flashcards').select('id').in('id', uniqueIds),
      visibleFilter,
    );
    if (cardError) return toDbFailure(cardError);
    const eligibleIds = new Set(dbRows(cardRows).map((row) => row.id));

    // One read for the existing review states of every unique item id (≤100 ids).
    const { data: stateRows, error: stateError } = await supabase
      .from('flashcard_review_state')
      .select('*')
      .eq('user_id', ctx.userId)
      .in('flashcard_id', uniqueIds);
    if (stateError) return toDbFailure(stateError);

    const existingById = new Map<string, ReviewStateRow>();
    for (const row of dbRows(stateRows as Array<ReviewStateRow & { flashcard_id: string }>)) {
      existingById.set(row.flashcard_id, row);
    }

    // Plan every item in order, replacing the in-memory state per duplicate id so
    // the second rating sees the first one's plan exactly like a sequential log.
    const now = new Date();
    const plans: Array<{ item: BatchPracticeInput['items'][number]; plan: ReviewStatePlan }> = [];
    const workingStates = new Map(existingById);
    for (const item of data.items) {
      if (!eligibleIds.has(item.flashcardId)) continue;
      const found = workingStates.get(item.flashcardId);
      const existing = found ? found : null;
      const confidenceLevel = item.confidenceLevel;
      const plan = planReviewState({
        existing,
        settings,
        rating: toRating(confidenceLevel === undefined ? 3 : confidenceLevel),
        now,
      });
      plans.push({ item, plan });
      workingStates.set(item.flashcardId, planToReviewStateRow(plan));
    }

    // Collect every load-balanced base once and fetch the window counts in one RPC.
    const baseKeys = new Set<number>();
    let maxFuzz = 0;
    for (const { plan } of plans) {
      if (plan.fuzzRangeDays > 0) {
        baseKeys.add(plan.nextReviewAt.getTime());
        maxFuzz = Math.max(maxFuzz, plan.fuzzRangeDays);
      }
    }
    const loadCounts =
      maxFuzz > 0
        ? await this.getReviewLoadCounts(
            [...baseKeys].toSorted((a, b) => a - b).map((ms) => new Date(ms).toISOString()),
            maxFuzz,
          )
        : new Map<number, Map<number, number>>();

    const currentScheduled = new Map<string, string>();
    for (const [cardId, row] of existingById) {
      currentScheduled.set(cardId, row.next_review_at);
    }

    for (const { item, plan } of plans) {
      if (plan.fuzzRangeDays > 0) {
        let baseCounts = loadCounts.get(plan.nextReviewAt.getTime());
        if (baseCounts === undefined) baseCounts = new Map<number, number>();
        const offset = chooseLoadBalancedOffset(baseCounts, plan.fuzzRangeDays);
        plan.nextReviewAt = addDays(plan.nextReviewAt, offset);
      }

      // Later items see this write's date change the same way a sequential log would.
      if (loadCounts.size > 0) {
        const oldScheduled = currentScheduled.get(item.flashcardId);
        const newScheduled = plan.nextReviewAt.toISOString();
        for (const [baseMs, offsets] of loadCounts) {
          const base = new Date(baseMs);
          adjustLoadCount(offsets, base, oldScheduled, maxFuzz, -1);
          adjustLoadCount(offsets, base, newScheduled, maxFuzz, 1);
        }
      }
      currentScheduled.set(item.flashcardId, plan.nextReviewAt.toISOString());
    }

    // Deduplicate the final state per card; accumulate the flags one card can
    // receive across duplicate items in input order.
    const finalStates = new Map<string, BatchReviewStateRow>();
    for (const { item, plan } of plans) {
      const prior = finalStates.get(item.flashcardId);
      const priorIsNew = prior ? prior.is_new : false;
      const priorSuspend = prior ? prior.suspend : false;
      finalStates.set(item.flashcardId, {
        ...reviewStateFields(plan, plan.nextReviewAt.toISOString()),
        flashcard_id: item.flashcardId,
        is_new: priorIsNew || plan.isNew,
        suspend: priorSuspend || plan.suspend,
      });
    }

    const practiceItems = data.items.map((item) => {
      const confidenceLevel = item.confidenceLevel;
      const sessionId = item.sessionId;
      return {
        flashcard_id: item.flashcardId,
        was_correct: item.wasCorrect,
        confidence_level: confidenceLevel === undefined ? null : confidenceLevel,
        session_id: sessionId === undefined ? null : sessionId,
      };
    });

    const { data: saved, error: saveError } = await supabase.rpc('save_practice_batch', {
      p_practice: practiceItems,
      p_states: [...finalStates.values()],
      p_filter_type: scope.filterType,
      p_organization_id: scope.organizationId === null ? undefined : scope.organizationId,
      p_personal_only: scope.personalOnly,
    });
    if (saveError) return toDbFailure(saveError);

    const savedPayload = parseRpcJson(SavePracticeBatchSchema, saved, { results: [] });
    return success({ success: true, results: savedPayload.results });
  }

  /**
   * Stops a per-card practice read or write unless the caller can read the card
   * in the active scope (#1785). A card outside the scope answers `NOT_FOUND`,
   * exactly like a missing one; a failed read is a server error, so the caller's
   * write fails and its batch is retried instead of dropped (#1805).
   */
  private async assertCardVisible(
    flashcardId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<never> | null> {
    const card = await flashcardService.loadVisible(flashcardId, ctx);
    if (isFailure(card)) return card;
    return card.data ? null : failure('NOT_FOUND');
  }

  private async getReviewState(
    flashcardId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<ReviewStateRow | null>> {
    const supabase = await this.clientFactory();

    const { data } = await supabase
      .from('flashcard_review_state')
      .select('*')
      .eq('user_id', ctx.userId)
      .eq('flashcard_id', flashcardId)
      .maybeSingle();

    return success(data);
  }

  private async ensureStudySettings(ctx: RequestContext): Promise<ServiceResult<StudySettingsRow>> {
    const supabase = await this.clientFactory();

    const { data: existing } = await supabase
      .from('user_study_settings')
      .select('*')
      .eq('user_id', ctx.userId)
      .maybeSingle();

    if (existing) return success(existing);

    const { data: created, error } = await supabase
      .from('user_study_settings')
      .insert({ user_id: ctx.userId })
      .select()
      .single();

    if (error) return toDbFailure(error);
    return success(created);
  }

  private async resetDailyIfNeeded(ctx: RequestContext): Promise<ServiceResult<StudySettingsRow>> {
    const supabase = await this.clientFactory();
    const settingsResult = await this.ensureStudySettings(ctx);
    if (!settingsResult.success) return settingsResult;
    const settings = settingsResult.data;

    const today = new Date().toISOString().slice(0, 10);
    if (settings.daily_reset_date < today) {
      const { data: updated, error } = await supabase
        .from('user_study_settings')
        .update({ new_cards_introduced: 0, daily_reset_date: today })
        .eq('user_id', ctx.userId)
        .select()
        .single();

      if (error) return toDbFailure(error);
      return success(updated);
    }

    return success(settings);
  }

  async getSettings(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const settingsResult = await this.resetDailyIfNeeded(ctx);
    if (!settingsResult.success) return settingsResult;
    const settings = settingsResult.data;
    const budget = Math.max(0, settings.new_cards_per_day - settings.new_cards_introduced);
    const actualNew = await this.countNewCards(ctx);

    // Today's reviews, for the daily goal's progress (same UTC day the daily reset uses).
    const supabase = await this.clientFactory();
    const { data: daily } = await supabase
      .from('user_daily_activity')
      .select('reviews_count')
      .eq('user_id', ctx.userId)
      .eq('date', new Date().toISOString().slice(0, 10))
      .maybeSingle();

    return success({
      learningSteps: settings.learning_steps,
      newCardsPerDay: settings.new_cards_per_day,
      newCardsIntroduced: settings.new_cards_introduced,
      leechThreshold: settings.leech_threshold,
      dailyResetDate: settings.daily_reset_date,
      remainingNewCards: Math.min(budget, actualNew),
      totalNewCards: actualNew,
      dailyReviewGoal: settings.daily_review_goal,
      showRatingHints: settings.show_rating_hints,
      reviewedToday: daily?.reviews_count ?? 0,
    });
  }

  /**
   * The student's own study settings: the daily review goal (0 = off) and the new cards per day
   * (0 = paused). Only the fields in `input` change.
   */
  async updateSettings(
    ctx: RequestContext,
    input: UpdateStudySettingsInput,
  ): Promise<ServiceResult<unknown>> {
    const ensured = await this.ensureStudySettings(ctx);
    if (!ensured.success) return ensured;

    const supabase = await this.clientFactory();
    const { error } = await supabase
      .from('user_study_settings')
      .update(
        pickDefined({
          daily_review_goal: input.dailyReviewGoal,
          new_cards_per_day: input.newCardsPerDay,
          show_rating_hints: input.showRatingHints,
        }),
      )
      .eq('user_id', ctx.userId);
    if (error) return toDbFailure(error);

    return this.getSettings(ctx);
  }

  private async countNewCards(ctx: RequestContext): Promise<number> {
    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return 0;

    const { filterType, organizationId } = resolveFilterType(filter, ctx);

    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('count_new_cards', {
      p_user_id: ctx.userId,
      p_filter_type: filterType,
      // The SQL parameter defaults to NULL; omitting it is equivalent.
      p_organization_id: organizationId ?? undefined,
      // A NULL org means "any org" in the RPC, so the personal scope travels as
      // its own flag (#1785).
      p_personal_only: filter.organization_id_null === true,
    });

    if (error) return 0;
    return data;
  }

  private async upsertReviewState(
    flashcardId: string,
    _wasCorrect: boolean,
    confidenceLevel: number | undefined,
    ctx: RequestContext,
  ): Promise<ServiceResult<ReviewStateRow>> {
    const supabase = await this.clientFactory();

    const existingResult = await this.getReviewState(flashcardId, ctx);
    if (!existingResult.success) return existingResult;
    const existing = existingResult.data;
    const settingsResult = await this.resetDailyIfNeeded(ctx);
    if (!settingsResult.success) return settingsResult;
    const settings = settingsResult.data;

    const rating = confidenceLevel === undefined ? toRating(3) : toRating(confidenceLevel);
    const plan = planReviewState({ existing, settings, rating, now: new Date() });

    let nextReviewAt = plan.nextReviewAt;
    if (plan.fuzzRangeDays > 0) {
      nextReviewAt = await this.pickLoadBalancedDate(ctx, plan.nextReviewAt, plan.fuzzRangeDays);
    }

    const { data: reviewState, error } = await supabase
      .from('flashcard_review_state')
      .upsert(
        {
          user_id: ctx.userId,
          flashcard_id: flashcardId,
          ...reviewStateFields(plan, nextReviewAt.toISOString()),
        },
        {
          onConflict: 'user_id, flashcard_id',
        },
      )
      .select()
      .single();

    if (error) return toDbFailure(error);

    if (plan.suspend) {
      // The suspension is what removes the card from review, so a failed insert
      // has to fail the write instead of leaving it due.
      const { error: suspendError } = await supabase.from('suspended_cards').upsert(
        {
          user_id: ctx.userId,
          flashcard_id: flashcardId,
          reason: 'leech',
        },
        { onConflict: 'user_id, flashcard_id', ignoreDuplicates: true },
      );
      if (suspendError) return toDbFailure(suspendError);
    }

    if (plan.isNew) {
      const { error: introError } = await supabase
        .from('user_study_settings')
        .update({ new_cards_introduced: settings.new_cards_introduced + 1 })
        .eq('user_id', ctx.userId);
      if (introError) return toDbFailure(introError);
    }

    return success(reviewState);
  }

  private async getReviewLoadCounts(bases: readonly string[], fuzz: number): Promise<LoadCountMap> {
    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_review_load_counts', {
      p_bases: [...bases],
      p_fuzz: fuzz,
    });
    if (error) {
      warn('flashcard practice load counts read failed');
      return new Map();
    }
    return toLoadCountMap(parseRpcJson(ReviewLoadCountsSchema, data, []));
  }

  /**
   * Load balancing: within ±fuzzRangeDays of the naturally-computed due
   * date, picks whichever day already has the fewest cards due for this
   * user (ties broken toward the natural date) instead of always landing
   * on the same day as every other card scheduled in the same session.
   * Prevents "clumping" — e.g. reviewing 20 cards together all graduating
   * to a 6-day interval would otherwise all come due on the exact same
   * future day.
   */
  private async pickLoadBalancedDate(
    _ctx: RequestContext,
    baseDate: Date,
    fuzzRangeDays: number,
  ): Promise<Date> {
    const loadCounts = await this.getReviewLoadCounts([baseDate.toISOString()], fuzzRangeDays);
    const countsByOffset = new Map<number, number>();
    for (const offsets of loadCounts.values()) {
      for (const [offset, count] of offsets) countsByOffset.set(offset, count);
    }
    const bestOffset = chooseLoadBalancedOffset(countsByOffset, fuzzRangeDays);
    return addDays(baseDate, bestOffset);
  }

  async getDueCards(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
    limit: number = 20,
    newOnly: boolean = false,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success([]);

    const { filterType, organizationId } = resolveFilterType(filter, ctx);

    const settingsResult = await this.resetDailyIfNeeded(ctx);
    if (!settingsResult.success) return settingsResult;
    const settings = settingsResult.data;
    const newCardLimit = Math.max(0, settings.new_cards_per_day - settings.new_cards_introduced);

    const { data: rpcResult, error: rpcError } = await supabase.rpc('get_due_flashcards', {
      p_user_id: ctx.userId,
      p_filter_type: filterType,
      p_organization_id: organizationId ?? undefined,
      p_limit: newOnly ? Math.min(limit, newCardLimit) : limit,
      p_deck_ids: filters.deckIds?.length ? filters.deckIds : undefined,
      p_topic_ids: filters.topicIds?.length ? filters.topicIds : undefined,
      p_new_card_limit: newCardLimit,
      p_new_only: newOnly,
      // A NULL org means "any org" in the RPC, so the personal scope travels as
      // its own flag (#1785).
      p_personal_only: filter.organization_id_null === true,
    });

    if (rpcError) return toDbFailure(rpcError);
    const cards: DueFlashcardItem[] = parseRpcJson(DueFlashcardItemsSchema, rpcResult, []);

    return success(cards);
  }

  async getDueBreakdown(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter))
      return success({ total: 0, nextReviewAt: null, byTopic: {}, byDeck: {} });

    const { data, error } = await supabase.rpc('get_due_breakdown', {
      p_user_id: ctx.userId,
      p_created_by: filter.created_by ?? undefined,
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_topic_ids: undefined,
      p_deck_ids: undefined,
      p_personal_only: filter.organization_id_null === true,
    });

    if (error) return toDbFailure(error);

    const rpcResult = parseRpcJson(DueBreakdownSchema, data, EMPTY_DUE_BREAKDOWN);

    const byTopic: Record<string, number> = {};
    for (const t of rpcResult.byTopic) byTopic[t.topic_id] = t.count;

    const byDeck: Record<string, number> = {};
    for (const d of rpcResult.byDeck) byDeck[d.deck_id] = d.count;

    return success({
      total: rpcResult.total,
      nextReviewAt: rpcResult.nextReviewAt,
      byTopic,
      byDeck,
    });
  }

  async getDueCount(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
  ): Promise<ServiceResult<{ count: number }>> {
    const supabase = await this.clientFactory();

    const rbac = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(rbac)) return success({ count: 0 });

    const { data, error } = await supabase.rpc('get_due_breakdown', {
      p_user_id: ctx.userId,
      p_created_by: rbac.created_by ?? undefined,
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_topic_ids: filters.topicIds?.length ? filters.topicIds : undefined,
      p_deck_ids: filters.deckIds?.length ? filters.deckIds : undefined,
      p_personal_only: rbac.organization_id_null === true,
    });

    if (error) return toDbFailure(error);
    return success({ count: parseRpcJson(DueBreakdownSchema, data, EMPTY_DUE_BREAKDOWN).total });
  }

  async getStatsAll(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    // `flashcard_practice` and `flashcard_review_state` carry no scope of their
    // own, so counting by `user_id` alone counts every org row the caller ever
    // practised. The personal scope partitions both aggregates by the caller's
    // own NULL-org cards (#1785). Every other scope keeps the old user-wide
    // count, excluding only deck-suspended cards.
    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success(EMPTY_STATS_SUMMARY);

    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_practice_stats_summary', {
      p_personal_only: filter.organization_id_null === true,
    });
    if (error) return toDbFailure(error);

    return success(parseRpcJson(PracticeStatsSummarySchema, data, EMPTY_STATS_SUMMARY));
  }

  async getStateBreakdown(ctx: RequestContext): Promise<ServiceResult<StateBreakdown>> {
    const supabase = await this.clientFactory();

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');

    if (isImpossibleFilter(filter)) {
      return success({ ...EMPTY_STATE_BREAKDOWN });
    }

    const { data, error } = await supabase.rpc('get_practice_state_breakdown', {
      p_user_id: ctx.userId,
      p_created_by: filter.created_by ?? undefined,
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_personal_only: filter.organization_id_null === true,
    });

    if (error) {
      return success({ ...EMPTY_STATE_BREAKDOWN });
    }

    return success(parseRpcJson(StateBreakdownSchema, data, EMPTY_STATE_BREAKDOWN));
  }

  async getStatsForFlashcard(
    flashcardId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    // The answer names the card in `reviewState`, so it must be a card the caller
    // can read in the active scope (#1785). A failed read is a server error, not
    // a card that does not exist (#1805).
    const denied = await this.assertCardVisible(flashcardId, ctx);
    if (denied) return denied;

    const supabase = await this.clientFactory();

    const { data, error } = await supabase.rpc('get_flashcard_practice_aggregate', {
      p_flashcard_id: flashcardId,
    });
    if (error) return toDbFailure(error);
    const aggregate = parseRpcJson(
      FlashcardPracticeAggregateSchema,
      data,
      EMPTY_PRACTICE_AGGREGATE,
    );

    const reviewStateResult = await this.getReviewState(flashcardId, ctx);
    if (!reviewStateResult.success) return reviewStateResult;

    const { totalAttempts, correctAttempts, responseTimeMsSum } = aggregate;
    const avgResponseTime = responseTimeMsSum / (totalAttempts || 1);

    return success({
      totalAttempts,
      correctRate: totalAttempts > 0 ? Math.round((correctAttempts / totalAttempts) * 100) : 0,
      averageResponseTimeMs: Math.round(avgResponseTime),
      mistakeCount: totalAttempts - correctAttempts,
      // Raw SM-2 scheduling row; `sm2_lapse_count` is a leech signal, not „Pomyłki”.
      reviewState: reviewStateResult.data,
    });
  }

  async getAllCardStats(
    ctx: RequestContext,
    filters?: {
      deckIds?: string[];
      topicIds?: string[];
      state?: string;
      sortBy?: string;
      order?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<ServiceResult<unknown>> {
    // Group scope needs the resolved member-of-group card filter; the synchronous
    // `buildQueryFilter` only signals `_useRpc` and would fall back to an
    // org-wide read here (#343).
    const cardFilter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(cardFilter)) return success(EMPTY_CARD_STATS_PAGE);

    const scope = resolveScopeFilter(cardFilter, ctx);
    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_card_stats_page', {
      p_filter_type: scope.filterType,
      p_organization_id: scope.organizationId === null ? undefined : scope.organizationId,
      p_personal_only: scope.personalOnly,
      p_state: filters?.state,
      p_after_id: filters?.cursor,
      p_limit: filters?.limit ?? 50,
    });
    if (error) return toDbFailure(error);

    const page = parseRpcJson(CardStatsPageSchema, data, EMPTY_CARD_STATS_PAYLOAD);

    const lastItem = page.items.at(-1);
    let items = [...page.items];

    // `suspended` is resolved in SQL (before the page slice); the other states
    // are derived from the row, so they filter after the page arrives.
    if (filters?.state && filters.state !== 'suspended') {
      items = items.filter((i) => i.state === filters.state);
    }

    const sortField = filters?.sortBy ?? 'createdAt';
    const sortOrder = filters?.order === 'asc' ? 1 : -1;
    items.sort((a: CardStatsItem, b: CardStatsItem) => {
      const av = readColumn(a, sortField) ?? '';
      const bv = readColumn(b, sortField) ?? '';
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sortOrder;
      return sortText(av).localeCompare(sortText(bv)) * sortOrder;
    });

    const nextCursor = page.hasMore && lastItem ? lastItem.id : null;

    return success({ items, nextCursor, hasMore: page.hasMore });
  }

  private async getMatchingFlashcardIds(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
  ): Promise<string[]> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    const scope = resolveScopeFilter(filter, ctx);
    if (scope.filterType === 'impossible') return [];

    const ids: string[] = [];
    let afterId: string | undefined;

    for (;;) {
      const { data, error } = await supabase.rpc('get_practice_matching_flashcard_ids', {
        ...practiceScopeArgs(scope, filters),
        p_after_id: afterId,
        p_limit: CARD_ID_PAGE,
      });
      if (error) return [];

      const page = dbRows(data);
      ids.push(...page);
      if (page.length < CARD_ID_PAGE) return ids;

      const lastId = page[page.length - 1];
      if (lastId === undefined) return ids;
      afterId = lastId;
    }
  }

  async completeSession(
    data: CompleteSessionInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const { error } = await supabase.from('flashcard_study_sessions').insert({
      id: data.sessionId,
      user_id: ctx.userId,
      started_at: data.startedAt,
      completed_at: data.completedAt,
      duration_ms: data.durationMs,
      cards_studied: data.cardsStudied,
      cards_correct: data.cardsCorrect,
      deck_ids: data.deckIds ?? [],
      mode: data.mode,
    });

    if (error) return toDbFailure(error);

    return success(undefined);
  }

  async getCardsForPractice(
    ctx: RequestContext,
    filters: { deckIds?: string[]; topicIds?: string[] },
    page?: { cursor?: string; limit?: number },
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    const scope = resolveScopeFilter(filter, ctx);
    if (scope.filterType === 'impossible') {
      return success(EMPTY_PRACTICE_CARDS_PAGE);
    }

    const limit = page?.limit;
    const { data, error } = await supabase.rpc('get_practice_cards_page', {
      ...practiceScopeArgs(scope, filters),
      p_after_id: page?.cursor,
      p_limit: limit === undefined ? 100 : limit,
    });

    if (error) return toDbFailure(error);

    return success(parseRpcJson(PracticeCardsPageSchema, data, EMPTY_PRACTICE_CARDS_PAGE));
  }
}

/**
 * Maps the compound filter from buildQueryFilter to the RPC
 * parameter format expected by practice functions.
 *
 *   `_useRpc` (group scope) → 'university': own cards in the active
 *                             organization **or** cards shared with the
 *                             caller's groups (mirrors `accessibleFilter`)
 *   created_by present      → own scope (user's content in current org)
 *   empty filter            → any scope (no filtering)
 */
function resolveFilterType(
  filter: Record<string, unknown>,
  ctx: RequestContext,
): { filterType: string; organizationId: string | null } {
  if ('_useRpc' in filter) {
    return { filterType: 'university', organizationId: ctx.activeOrgId ?? null };
  }
  if (filter.created_by) {
    return { filterType: 'own', organizationId: ctx.activeOrgId ?? null };
  }
  return { filterType: 'any', organizationId: null };
}

/**
 * Maps an `accessibleFilter`/`buildQueryFilter` shape to the explicit scope
 * predicate of the bounded practice RPCs, including the organization and group
 * branches the legacy due RPCs do not express.
 */
interface PracticeScope {
  filterType: string;
  organizationId: string | null;
  personalOnly: boolean;
}

function practiceScopeArgs(
  scope: PracticeScope,
  filters: { deckIds?: string[]; topicIds?: string[] },
): {
  p_filter_type: string;
  p_organization_id: string | undefined;
  p_personal_only: boolean;
  p_deck_ids: string[] | undefined;
  p_topic_ids: string[] | undefined;
} {
  return {
    p_filter_type: scope.filterType,
    p_organization_id: scope.organizationId === null ? undefined : scope.organizationId,
    p_personal_only: scope.personalOnly,
    p_deck_ids: filters.deckIds?.length ? filters.deckIds : undefined,
    p_topic_ids: filters.topicIds?.length ? filters.topicIds : undefined,
  };
}

function resolveScopeFilter(filter: QueryFilter, ctx: RequestContext): PracticeScope {
  if (isImpossibleFilter(filter)) {
    return { filterType: 'impossible', organizationId: null, personalOnly: false };
  }
  if (filter.organization_id_null) {
    return { filterType: 'own', organizationId: null, personalOnly: true };
  }
  if ('_useRpc' in filter || filter.or) {
    return { filterType: 'group', organizationId: ctx.activeOrgId, personalOnly: false };
  }
  if (filter.created_by) {
    return {
      filterType: 'own',
      organizationId: filter.organization_id ? filter.organization_id : ctx.activeOrgId,
      personalOnly: false,
    };
  }
  if (filter.organization_id) {
    return {
      filterType: 'organization',
      organizationId: filter.organization_id,
      personalOnly: false,
    };
  }
  return { filterType: 'any', organizationId: ctx.activeOrgId, personalOnly: false };
}
export const flashcardPracticeService = wrapService(
  new FlashcardPracticeService(createClient),
  'flashcard-practice.service',
);
