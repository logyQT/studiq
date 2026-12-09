import type { RequestContext } from '@studiq/authz';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { warn } from '@studiq/server/lib/log';
import { accessibleFilter, buildQueryFilter, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { pickDefined } from '@studiq/server/lib/query-list';
import { idChunks } from '@studiq/server/lib/id-chunks';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { flashcardService } from '@studiq/server/services/flashcard.service';
import {
  type BatchPracticeInput,
  type BatchPracticeResultItem,
  type CardStatsItem,
  type CompleteSessionInput,
  DueBreakdownSchema,
  type DueBreakdownResponse,
  DueFlashcardItemsSchema,
  type DueFlashcardItem,
  type PracticeMode,
  type PracticeSummary,
  type StateBreakdown,
  StateBreakdownSchema,
} from '@studiq/server/models/flashcard-practice.model';
import type {
  IntervalUnit,
  LearningState,
  Rating,
} from '@studiq/server/models/flashcard-spaced-repetition.model';
import { flashcardSpacedRepetitionService } from '@studiq/server/services/flashcard-spaced-repetition.service';
import type { UpdateStudySettingsInput } from '@studiq/server/models/study-settings.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isRecord, readColumn } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import type { Database, Json } from '../types/database';

/** Clamp a caller-supplied confidence to the SRS rating scale (1–4). */
function toRating(value: number): Rating {
  if (value <= 1) return 1;
  if (value < 3) return 2;
  if (value < 4) return 3;
  return 4;
}

/** Narrow the free-form `interval_unit` `text` column to the SRS unit union. */
function isIntervalUnit(value: unknown): value is IntervalUnit {
  return value === 'minutes' || value === 'days';
}

/** The name of a to-one (or, defensively, to-many) `topics` embed. */
function topicName(topic: unknown): string | undefined {
  const first: unknown = Array.isArray(topic) ? topic[0] : topic;
  return isRecord(first) && typeof first.name === 'string' ? first.name : undefined;
}

/** Sort text of a column value: scalars stringify, anything else sorts as empty. */
function sortText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Narrow a free-form `text` column to the SRS learning-state union. */
function toLearningState(value: string): LearningState {
  switch (value) {
    case 'new':
    case 'learning':
    case 'review':
    case 'relearning':
      return value;
    // `calculateNextReview` falls through to `handleReview` for unknown values.
    default:
      return 'review';
  }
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
};

/** Leeches rest 7 days after the threshold lapse, then 30 days, then suspend. */
const LEECH_REST_DAYS = [7, 30] as const;

/**
 * One `flashcard_review_state` row as the table returns it; `getStatsAll` reads
 * every scoped row, not the narrowed columns the SRS boundary needs.
 */
type ReviewStateListRow = Database['public']['Tables']['flashcard_review_state']['Row'];

/**
 * PostgREST returns at most `max_rows` rows in one response (`supabase/config.toml`),
 * so the scoped card set is read page by page; one read silently truncates at 1,000.
 */
const CARD_ID_PAGE = 1000;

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

    const supabase = await this.clientFactory();
    const results: BatchPracticeResultItem[] = [];

    for (const item of data.items) {
      // The session client re-queues the whole batch on a non-2xx, so an
      // unreadable id must not fail it. The item is dropped instead: no row is
      // written, and the answer names no card outside the active scope — a card
      // from another scope answers exactly like a missing one (#1785). A read
      // fault is different: it fails the batch, so the client retries instead of
      // losing the rating (#1805).
      const card = await flashcardService.loadVisible(item.flashcardId, ctx);
      if (isFailure(card)) return card;
      if (!card.data) continue;

      const { error: practiceError } = await supabase.from('flashcard_practice').insert({
        user_id: ctx.userId,
        flashcard_id: item.flashcardId,
        was_correct: item.wasCorrect,
        confidence_level: item.confidenceLevel ?? null,
        session_id: item.sessionId ?? null,
      });

      if (practiceError) return toDbFailure(practiceError);

      const reviewStateResult = await this.upsertReviewState(
        item.flashcardId,
        item.wasCorrect,
        item.confidenceLevel,
        ctx,
      );
      if (!reviewStateResult.success) return reviewStateResult;
      const state = reviewStateResult.data;
      results.push({
        flashcardId: item.flashcardId,
        isLeech: state.is_leech,
        leechStage: state.leech_stage,
        leechRestUntil: state.leech_rest_until,
        suspended: state.leech_stage === 3,
      });
    }

    return success({ success: true, results });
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

    const rating = toRating(confidenceLevel ?? 3);

    const result = flashcardSpacedRepetitionService.calculateNextReview({
      learningState: toLearningState(existing?.learning_state ?? 'new'),
      currentStep: existing?.learning_step ?? 0,
      learningSteps: settings.learning_steps,
      rating,
      easinessFactor: existing?.easiness_factor ?? 2.5,
      interval: existing?.interval_days ?? 0,
      repetitions: existing?.repetitions ?? 0,
      lapseCount: existing?.sm2_lapse_count ?? 0,
      leechThreshold: settings.leech_threshold,
    });

    const quality = flashcardSpacedRepetitionService.mapToQuality(rating);

    // Only a *new* lapse at or past the threshold advances the ladder. A correct
    // review must leave both the stage and the rest untouched, and a rescheduled
    // review of an already-leeched card must not advance it again (#1063).
    const existingStage = existing?.leech_stage ?? 0;
    const lapseIncreased = result.lapseCount > (existing?.sm2_lapse_count ?? 0);
    const advanced = lapseIncreased && result.lapseCount >= settings.leech_threshold;
    const leechStage = advanced ? Math.min(existingStage + 1, 3) : existingStage;

    let leechRestUntil: string | null = existing?.leech_rest_until ?? null;
    if (advanced) {
      if (leechStage === 1) leechRestUntil = addDays(new Date(), LEECH_REST_DAYS[0]).toISOString();
      else if (leechStage === 2)
        leechRestUntil = addDays(new Date(), LEECH_REST_DAYS[1]).toISOString();
      // Stage 3 is an indefinite suspension: no rest date, the exclusion row does the work.
      else leechRestUntil = null;
    }

    let nextReviewAt = result.nextReviewAt;
    if (result.learningState === 'review') {
      const fuzzRangeDays = flashcardSpacedRepetitionService.getFuzzRangeDays(result.newInterval);
      if (fuzzRangeDays > 0) {
        nextReviewAt = await this.pickLoadBalancedDate(ctx, result.nextReviewAt, fuzzRangeDays);
      }
    }

    const { data: reviewState, error } = await supabase
      .from('flashcard_review_state')
      .upsert(
        {
          user_id: ctx.userId,
          flashcard_id: flashcardId,
          easiness_factor: result.newEasinessFactor,
          interval_days: result.newInterval,
          interval_unit: result.intervalUnit,
          repetitions: result.newRepetitions,
          next_review_at: nextReviewAt.toISOString(),
          last_reviewed_at: new Date().toISOString(),
          last_quality: quality,
          learning_state: result.learningState,
          learning_step: result.learningStep,
          sm2_lapse_count: result.lapseCount,
          is_leech: result.isLeech,
          leech_stage: leechStage,
          leech_rest_until: leechRestUntil,
        },
        {
          onConflict: 'user_id, flashcard_id',
        },
      )
      .select()
      .single();

    if (error) return toDbFailure(error);

    if (advanced && leechStage === 3) {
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

    if (!existing) {
      const { error: introError } = await supabase
        .from('user_study_settings')
        .update({ new_cards_introduced: settings.new_cards_introduced + 1 })
        .eq('user_id', ctx.userId);
      if (introError) return toDbFailure(introError);
    }

    return success(reviewState);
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
    ctx: RequestContext,
    baseDate: Date,
    fuzzRangeDays: number,
  ): Promise<Date> {
    const supabase = await this.clientFactory();

    const windowStart = new Date(baseDate);
    windowStart.setUTCDate(windowStart.getUTCDate() - fuzzRangeDays);
    const windowEnd = new Date(baseDate);
    windowEnd.setUTCDate(windowEnd.getUTCDate() + fuzzRangeDays + 1);

    const { data } = await supabase
      .from('flashcard_review_state')
      .select('next_review_at')
      .eq('user_id', ctx.userId)
      .gte('next_review_at', windowStart.toISOString())
      .lt('next_review_at', windowEnd.toISOString());

    const dayMs = 24 * 60 * 60 * 1000;
    const countsByOffset = new Map<number, number>();
    for (const row of (data ?? []) as { next_review_at: string }[]) {
      const offset = Math.round(
        (new Date(row.next_review_at).getTime() - baseDate.getTime()) / dayMs,
      );
      countsByOffset.set(offset, (countsByOffset.get(offset) ?? 0) + 1);
    }

    let bestOffset = 0;
    let bestCount = countsByOffset.get(0) ?? 0;
    let bestAbs = 0;
    for (let offset = -fuzzRangeDays; offset <= fuzzRangeDays; offset++) {
      const count = countsByOffset.get(offset) ?? 0;
      const abs = Math.abs(offset);
      if (count < bestCount || (count === bestCount && abs < bestAbs)) {
        bestCount = count;
        bestOffset = offset;
        bestAbs = abs;
      }
    }

    const picked = new Date(baseDate);
    picked.setUTCDate(picked.getUTCDate() + bestOffset);
    return picked;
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
    const supabase = await this.clientFactory();
    const suspendedCardIds = await this.getSuspendedCardIds(ctx);

    // `flashcard_practice` and `flashcard_review_state` carry no scope of their
    // own, so counting by `user_id` alone counts every org row the caller ever
    // practised. The personal scope resolves its accessible cards first and
    // partitions both reads by them (#1785). Every other scope keeps the old
    // count.
    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    let scopedCardIds: string[] | null = null;
    if (filter.organization_id_null === true) {
      scopedCardIds = await this.getMatchingFlashcardIds(ctx, {});
    }

    // `.in()` values travel in the request URL, which the gateway refuses past
    // ~15 KB (#1780), so the scoped ids go to both reads in bounded chunks.
    // `null` is the unscoped org read; an empty set has no chunk and therefore
    // issues no query, so it answers the zero envelope below.
    const idLists = scopedCardIds === null ? [null] : idChunks(scopedCardIds);

    let totalPracticed = 0;
    for (const cardIds of idLists) {
      let practiceQuery = supabase
        .from('flashcard_practice')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', ctx.userId);

      if (cardIds) {
        practiceQuery = practiceQuery.in('flashcard_id', cardIds);
      }

      if (suspendedCardIds.length > 0) {
        practiceQuery = practiceQuery.filter(
          'flashcard_id',
          'not.in',
          `(${suspendedCardIds.join(',')})`,
        );
      }

      const { count, error: countError } = await practiceQuery;
      if (countError) return toDbFailure(countError);
      totalPracticed += count ?? 0;
    }

    const filteredStates: ReviewStateListRow[] = [];
    for (const cardIds of idLists) {
      let stateQuery = supabase
        .from('flashcard_review_state')
        .select('*')
        .eq('user_id', ctx.userId);

      if (cardIds) {
        stateQuery = stateQuery.in('flashcard_id', cardIds);
      }

      if (suspendedCardIds.length > 0) {
        stateQuery = stateQuery.filter('flashcard_id', 'not.in', `(${suspendedCardIds.join(',')})`);
      }

      const { data: stateRows } = await stateQuery;
      filteredStates.push(...(stateRows ?? []));
    }

    const now = new Date();
    const totalDue = filteredStates.filter((s) => new Date(s.next_review_at) <= now).length;

    const avgEF =
      filteredStates.length > 0
        ? filteredStates.reduce((sum, s) => sum + s.easiness_factor, 0) / filteredStates.length
        : 0;

    return success({
      totalPracticed,
      totalDue,
      totalCardsReviewed: filteredStates.length,
      averageEasinessFactor: Math.round(avgEF * 100) / 100,
    });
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

    const { data: attempts, error } = await supabase
      .from('flashcard_practice')
      .select('*')
      .eq('flashcard_id', flashcardId)
      .eq('user_id', ctx.userId)
      .order('practiced_at', { ascending: false });

    if (error) return toDbFailure(error);

    const reviewStateResult = await this.getReviewState(flashcardId, ctx);
    if (!reviewStateResult.success) return reviewStateResult;

    const practice = dbRows(attempts);
    const totalAttempts = practice.length;
    const correctAttempts = practice.filter((a) => a.was_correct).length;
    const avgResponseTime =
      practice.reduce((sum, a) => sum + (a.response_time_ms ?? 0), 0) / (totalAttempts || 1);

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
    const supabase = await this.clientFactory();

    // Group scope needs the resolved member-of-group card ids; the synchronous
    // `buildQueryFilter` only signals `_useRpc` and would fall back to an
    // org-wide read here (#343).
    const cardFilter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    const suspendedCardIds = await this.getSuspendedCardIds(ctx);

    let query = supabase.from('flashcards').select('id, front, back, created_at');

    if (isImpossibleFilter(cardFilter))
      return success({ items: [], nextCursor: null, hasMore: false });
    if (cardFilter.or) {
      query = query.or(cardFilter.or);
    }
    if (cardFilter.organization_id) {
      query = query.eq('organization_id', cardFilter.organization_id);
    }
    if (cardFilter.created_by) {
      query = query.eq('created_by', cardFilter.created_by);
    }
    if (cardFilter.organization_id_null) {
      query = query.is('organization_id', null);
    }

    // A learner with more than a page of cards can have a suspended card past
    // the 100-row slice, so this filter has to reach the query, not the page.
    if (filters?.state === 'suspended') {
      const cardSuspensionIds = await this.getCardSuspensionIds(ctx);
      if (cardSuspensionIds.length === 0)
        return success({ items: [], nextCursor: null, hasMore: false });
      query = query.in('id', cardSuspensionIds);
    }

    if (suspendedCardIds.length > 0) {
      query = query.filter('id', 'not.in', `(${suspendedCardIds.join(',')})`);
    }

    const pageSize = Math.min(filters?.limit ?? 50, 100);
    query = query.order('id').limit(pageSize + 1);
    if (filters?.cursor) {
      query = query.gt('id', filters.cursor);
    }

    const { data: flashcards, error } = await query;
    if (error) return toDbFailure(error);

    const rows = dbRows(flashcards);
    const hasMore = rows.length > pageSize;
    const page = hasMore ? rows.slice(0, pageSize) : rows;

    if (page.length === 0) return success({ items: [], nextCursor: null, hasMore: false });

    const flashcardIds = page.map((fc) => fc.id);

    const { data: states } = await supabase
      .from('flashcard_review_state')
      .select('*')
      .eq('user_id', ctx.userId)
      .in('flashcard_id', flashcardIds);

    const stateMap = new Map((states ?? []).map((s) => [s.flashcard_id, s]));

    const { data: suspensions } = await supabase
      .from('suspended_cards')
      .select('flashcard_id')
      .eq('user_id', ctx.userId)
      .in('flashcard_id', flashcardIds);

    const suspendedIds = new Set((suspensions ?? []).map((s) => s.flashcard_id));

    const { data: practiceRows } = await supabase
      .from('flashcard_practice')
      .select('flashcard_id, was_correct, practiced_at')
      .eq('user_id', ctx.userId)
      .in('flashcard_id', flashcardIds)
      .order('practiced_at', { ascending: false });

    const practiceByCard = new Map<string, PracticeSummary>();
    for (const row of practiceRows ?? []) {
      // The query filters on `flashcard_id`, so NULLs cannot appear here.
      if (!row.flashcard_id) continue;
      const entry = practiceByCard.get(row.flashcard_id) ?? {
        total: 0,
        correct: 0,
        wrong: 0,
        lastPracticedAt: null,
      };
      entry.total++;
      if (row.was_correct) entry.correct++;
      else entry.wrong++;
      if (!entry.lastPracticedAt) entry.lastPracticedAt = row.practiced_at;
      practiceByCard.set(row.flashcard_id, entry);
    }

    let items = page.map((fc) => {
      const state = stateMap.get(fc.id) ?? null;
      const practice = practiceByCard.get(fc.id);

      const ls = state?.learning_state ?? null;
      const isLeech = state?.is_leech ?? false;
      let stateLabel: string;
      if (!state) stateLabel = 'new';
      else if (isLeech) stateLabel = 'leech';
      else stateLabel = ls ?? 'new';

      return {
        id: fc.id,
        front: fc.front,
        back: fc.back,
        createdAt: fc.created_at ?? null,
        state: stateLabel,
        totalAttempts: practice?.total ?? 0,
        correctRate:
          practice && practice.total > 0
            ? Math.round((practice.correct / practice.total) * 100)
            : 0,
        lastPracticedAt: practice?.lastPracticedAt ?? null,
        easinessFactor: state?.easiness_factor ?? null,
        intervalValue: state?.interval_days ?? null,
        intervalUnit: isIntervalUnit(state?.interval_unit) ? state.interval_unit : null,
        nextReviewAt: state?.next_review_at ?? null,
        repetitions: state?.repetitions ?? null,
        isLeech,
        suspended: suspendedIds.has(fc.id),
        leechStage: state?.leech_stage ?? 0,
        leechRestUntil: state?.leech_rest_until ?? null,
        learningStep: state?.learning_step ?? null,
        // „Pomyłki” is the practice log's wrong-answer count — the SM-2 lapse
        // counter is 0 until a card graduates, so it cannot represent this.
        mistakeCount: practice?.wrong ?? 0,
      };
    });

    // `suspended` is resolved by the query above (before the page slice); the
    // other states are derived from the row, so they filter after the map.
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

    const lastItem = page.at(-1);
    const nextCursor = hasMore && lastItem ? lastItem.id : null;

    return success({ items, nextCursor, hasMore });
  }

  private async getMatchingFlashcardIds(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
  ): Promise<string[]> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');

    if (isImpossibleFilter(filter)) return [];

    let topicCardIds: string[] | null = null;
    if (filters.topicIds && filters.topicIds.length > 0) {
      const { data: assignments } = await supabase
        .from('flashcard_topic_assignments')
        .select('flashcard_id')
        .in('topic_id', filters.topicIds);

      topicCardIds = [...new Set(assignments?.map((a) => a.flashcard_id) ?? [])];
      if (topicCardIds.length === 0) return [];
    }

    // A fresh builder per page: the filter chain is reused, and one read stops at
    // `max_rows`, so the paged read is what makes the set whole.
    const buildQuery = () => {
      let query = supabase.from('flashcards').select('id');
      if (filter.or) {
        query = query.or(filter.or);
      }
      if (filter.organization_id) {
        query = query.eq('organization_id', filter.organization_id);
      }
      if (filter.created_by) {
        query = query.eq('created_by', filter.created_by);
      }
      if (filter.organization_id_null) {
        query = query.is('organization_id', null);
      }
      if (topicCardIds) {
        query = query.in('id', topicCardIds);
      }
      if (filters.deckIds && filters.deckIds.length > 0) {
        query = query.in('deck_id', filters.deckIds);
      }
      return query;
    };

    const ids: string[] = [];
    for (let start = 0; ; start += CARD_ID_PAGE) {
      const { data, error } = await buildQuery()
        .order('id')
        .range(start, start + CARD_ID_PAGE - 1);
      if (error) return [];
      const page = dbRows(data);
      ids.push(...page.map((r) => r.id));
      if (page.length < CARD_ID_PAGE) return ids;
    }
  }

  /** Cards that belong to a deck the caller suspended (deck-level exclusion). */
  private async getSuspendedCardIds(ctx: RequestContext): Promise<string[]> {
    const supabase = await this.clientFactory();

    const { data: suspendedDecks } = await supabase
      .from('suspended_decks')
      .select('deck_id')
      .eq('user_id', ctx.userId);

    const deckIds = (suspendedDecks ?? []).map((s) => s.deck_id);
    if (deckIds.length === 0) return [];

    const { data: flashcards } = await supabase
      .from('flashcards')
      .select('id')
      .in('deck_id', deckIds);

    return [...new Set((flashcards ?? []).map((f) => f.id))];
  }

  /** The caller's own card suspensions (`suspended_cards`), the ids the session action writes. */
  private async getCardSuspensionIds(ctx: RequestContext): Promise<string[]> {
    const supabase = await this.clientFactory();

    const { data } = await supabase
      .from('suspended_cards')
      .select('flashcard_id')
      .eq('user_id', ctx.userId);

    return [...new Set((data ?? []).map((s) => s.flashcard_id))];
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
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success([]);

    const matchingIds = await this.getMatchingFlashcardIds(ctx, filters);

    if (matchingIds.length === 0) return success([]);

    // Both reads take the id list through `.in()`, so they are chunked the same
    // way the stats partition chunks it (#1780).
    const idLists = idChunks(matchingIds);

    const reviewStateChunks = await Promise.all(
      idLists.map((cardIds) =>
        supabase
          .from('flashcard_review_state')
          .select(
            'flashcard_id, easiness_factor, interval_days, interval_unit, repetitions, next_review_at, last_reviewed_at, last_quality, learning_state, learning_step, sm2_lapse_count, is_leech, leech_stage, leech_rest_until',
          )
          .eq('user_id', ctx.userId)
          .in('flashcard_id', cardIds),
      ),
    );

    const stateByCard = new Map(
      reviewStateChunks.flatMap((chunk) => chunk.data ?? []).map((s) => [s.flashcard_id, s]),
    );

    const cardChunks = await Promise.all(
      idLists.map((cardIds) =>
        supabase
          .from('flashcards')
          .select(
            'id, front, back, created_at, deck_id, flashcard_topic_assignments(topic_id, topics(name))',
          )
          .in('id', cardIds),
      ),
    );

    const cardError = cardChunks.find((chunk) => chunk.error)?.error;
    if (cardError) return toDbFailure(cardError);

    return success(
      cardChunks
        .flatMap((chunk) => dbRows(chunk.data))
        .map((fc) => {
          const state = stateByCard.get(fc.id);
          return {
            id: fc.id,
            front: fc.front,
            back: fc.back,
            createdAt: fc.created_at ?? null,
            // The query only joins topic assignments, so no deck name is available.
            deckName: null,
            topicNames: dbRows(fc.flashcard_topic_assignments).flatMap((a) => {
              // The generated types model `topics(name)` as a to-one embed
              // (object); tolerate the array shape too, as before.
              const name = topicName(a.topics);
              return name ? [name] : [];
            }),
            reviewState: state
              ? {
                  easinessFactor: state.easiness_factor,
                  intervalValue: state.interval_days,
                  intervalUnit: isIntervalUnit(state.interval_unit) ? state.interval_unit : null,
                  repetitions: state.repetitions,
                  nextReviewAt: state.next_review_at,
                  lastReviewedAt: state.last_reviewed_at,
                  lastQuality: state.last_quality,
                  learningState: state.learning_state,
                  learningStep: state.learning_step,
                  sm2LapseCount: state.sm2_lapse_count,
                  isLeech: state.is_leech,
                  // The client compares these with the batch result to spot the
                  // transition that advances the ladder, so a resting leech does
                  // not reopen the dialog on every review.
                  leechStage: state.leech_stage,
                  leechRestUntil: state.leech_rest_until,
                }
              : null,
          };
        }),
    );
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
export const flashcardPracticeService = wrapService(
  new FlashcardPracticeService(createClient),
  'flashcard-practice.service',
);
