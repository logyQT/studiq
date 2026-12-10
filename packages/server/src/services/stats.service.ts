import { buildQueryFilter, Permission } from '@studiq/server/lib/authz';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { buildReviewForecast } from '@studiq/server/lib/review-forecast';
import type { ReviewForecast } from '@studiq/server/models/stats.model';
import type { RequestContext } from '@studiq/authz';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { warn } from '@studiq/server/lib/log';
import { ownScopedQuery } from '@studiq/server/lib/query-list';
import { hiddenResultAssignmentIds } from '@studiq/server/lib/assignment-visibility';
import { gradableQuestionCounts } from '@studiq/server/lib/gradable-questions';
import { idChunks } from '@studiq/server/lib/id-chunks';
import { learnerIds } from '@studiq/server/lib/learner-roster';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import {
  MIN_PROBLEM_QUESTION_ANSWERS,
  ProblematicQuestionsSchema,
  type StudentStatsResponse,
  type TeacherFeedItem,
  TeacherFeedSchema,
  type TeacherGroupPerformance,
  TeacherGroupPerformanceSchema,
  type TeacherQuizStatsItem,
  type TeacherStatsQuery,
  type TeacherStatsResponse,
} from '@studiq/server/models/stats.model';
import { isRecord } from '@studiq/server/lib/record';
import { flashcardPracticeService } from '@studiq/server/services/flashcard-practice.service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * Single rounding rule for per-attempt percentages, clamped to 0–100. `avgScore`
 * in `getStudentStats` keeps its own expression on purpose — reusing this helper
 * there would change its rounding and shift existing values by ±1 — but is
 * clamped the same way. A bad denominator can never render 140 %.
 */
function percentageOf(attempt: { score: number | null }, total: number): number {
  return Math.min(100, Math.max(0, Math.round(((attempt.score ?? 0) / total) * 100)));
}

/**
 * Max score of an attempt: awarded points for assignment attempts, question
 * count for practice quizzes. Never 0, so it is always safe as a denominator.
 */
function attemptTotal(a: { total_questions: number; total_points?: number | null }): number {
  return Math.max(a.total_points ?? a.total_questions, 1);
}

/**
 * Attempt score as a percentage of its own scale, clamped to 0–100.
 *
 * Teacher aggregates mix assignment attempts (`score` = awarded points, max =
 * `total_points`) with practice attempts (`score` = correct answers, max =
 * `total_questions`), so raw scores are not comparable — each attempt has to be
 * normalised before averaging. The clamp guards the case where `score` exceeds
 * the `total_points` snapshot taken when the attempt started.
 */
function attemptScorePercent(a: {
  score: number | null;
  total_questions: number;
  total_points?: number | null;
}): number {
  const pct = ((a.score ?? 0) / attemptTotal(a)) * 100;
  return Math.min(100, Math.max(0, pct));
}

const EMPTY_GROUP_PERFORMANCE: TeacherGroupPerformance = {
  groups: [],
  totals: { students: 0, completedAttempts: 0, awaitingGrade: 0 },
};

/** PostgREST answers at most `api.max_rows` (1000) rows, so the read is paged. */
const ATTEMPT_PAGE = 1000;

/** Reads a to-one embed (a to-many shape is tolerated) as an untyped record. */
function toOne(value: unknown): Record<string, unknown> | null {
  const first: unknown = Array.isArray(value) ? value[0] : value;
  return isRecord(first) ? first : null;
}

/** `config` is a `json` column: the stored quiz title, when it has one. */
function configTitle(config: unknown): string | null {
  if (!isRecord(config)) return null;
  return typeof config.title === 'string' && config.title !== '' ? config.title : null;
}

/**
 * The caller's own, non-deleted questions in the active scope. Both the teacher totals and the
 * student content count read the same set, so a soft-deleted item is never counted (#1171).
 *
 * A missing active org is the personal scope, never "any org": the `NULL` conjunct keeps the
 * caller's org rows out of the personal answer (#1710).
 */
async function scopedQuestionRows(
  supabase: SupabaseClient<Database>,
  ctx: RequestContext,
): Promise<ServiceResult<Array<{ id: string; type: string; bank_id: string }>>> {
  const query = ownScopedQuery(
    supabase.from('questions').select('id, type, bank_id').neq('status', 'deleted'),
    ctx,
  );

  const { data, error } = await query;
  if (error) return toDbFailure(error);
  return success(dbRows(data));
}

export class StatsService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /**
   * Returns the caller's content counts and question statistics, scoped to the active
   * organization when present and to the caller's personal (`organization_id IS NULL`)
   * content otherwise. `subjectId` narrows the type split and problematic questions;
   * problematic questions with fewer than three answers are excluded.
   * Database response errors become failure results; rejected client or query calls propagate.
   */
  async getTeacherStats(
    ctx: RequestContext,
    filters?: TeacherStatsQuery,
  ): Promise<ServiceResult<TeacherStatsResponse>> {
    const supabase = await this.clientFactory();

    const questions = await scopedQuestionRows(supabase, ctx);
    if (isFailure(questions)) return questions;

    const flashcardsQuery = ownScopedQuery(supabase.from('flashcards').select('id'), ctx);
    const { data: flashcards, error: flashcardsError } = await flashcardsQuery;

    if (flashcardsError) return toDbFailure(flashcardsError);

    const rows = questions.data;

    // “Subject” counts are a group-by over the same own-questions row set, so
    // `subjectId` can only ever narrow the type split — it never widens the
    // query or leaks another tenant's counts.
    const countsByBank = new Map<string, number>();
    for (const row of rows) {
      countsByBank.set(row.bank_id, (countsByBank.get(row.bank_id) ?? 0) + 1);
    }

    const bankIds = [...countsByBank.keys()];
    const bankNames = new Map<string, string>();
    if (bankIds.length > 0) {
      const { data: banks, error: banksError } = await supabase
        .from('question_banks')
        .select('id, name')
        .in('id', bankIds);

      if (banksError) return toDbFailure(banksError);

      for (const bank of dbRows(banks)) bankNames.set(bank.id, bank.name);
    }

    const bySubject = bankIds
      .map((bankId) => ({
        subjectId: bankId,
        // A question can outlive visibility of its bank (e.g. the teacher left
        // the bank's org), so a missing name stays null instead of being faked.
        subjectName: bankNames.get(bankId) ?? null,
        questionCount: countsByBank.get(bankId) ?? 0,
      }))
      .toSorted((a, b) => {
        if (a.subjectName === null) return b.subjectName === null ? 0 : 1;
        if (b.subjectName === null) return -1;
        return a.subjectName.localeCompare(b.subjectName, 'pl');
      });

    // Postgres UUIDs compare case-insensitively; normalize so a hand-written
    // uppercase ?subjectId= matches the canonical lowercase bank_id.
    const subjectId = filters?.subjectId?.toLowerCase();
    const typeScope = subjectId ? rows.filter((row) => row.bank_id === subjectId) : rows;
    const byType: Record<string, number> = {};
    for (const row of typeScope) {
      byType[row.type] = (byType[row.type] ?? 0) + 1;
    }

    // Per-question accuracy is aggregated in SQL (#204): loading the class's
    // whole `student_answers` set here would hit PostgREST's 1000-row cap and
    // silently understate every correct rate.
    //
    // A NULL `p_organization_id` reads as "every org of the caller" in the RPC, so the personal
    // scope travels as an explicit mode flag (#1710).
    const personalScope = ctx.activeOrgId == null;
    const { data: problematicQuestions, error: problematicQuestionsError } = await supabase.rpc(
      'get_teacher_problematic_questions',
      {
        // `undefined` omits an argument whose SQL default is already NULL.
        p_user_id: ctx.userId,
        p_organization_id: ctx.activeOrgId ?? undefined,
        p_bank_id: subjectId,
        p_personal_only: personalScope,
      },
    );

    if (problematicQuestionsError) return toDbFailure(problematicQuestionsError);

    const parsedProblematicQuestions = ProblematicQuestionsSchema.safeParse(problematicQuestions);
    if (!parsedProblematicQuestions.success) {
      warn('teacher problematic-questions RPC payload failed validation');
    }
    const problematicRows = parsedProblematicQuestions.success
      ? parsedProblematicQuestions.data
      : [];

    return success({
      totalQuestions: rows.length,
      totalFlashcards: dbRows(flashcards).length,
      subject: {
        byType,
        problematicQuestions: problematicRows.filter(
          (question) => question.totalAnswers >= MIN_PROBLEM_QUESTION_ANSWERS,
        ),
      },
      bySubject,
    });
  }

  async getStudentStats(ctx: RequestContext): Promise<ServiceResult<StudentStatsResponse>> {
    const supabase = await this.clientFactory();

    // quiz_attempts, flashcard_practice and flashcard_review_state are pure user-activity
    // logs keyed by user_id (flashcard_id for practice), so the attempt and practice
    // aggregates stay unscoped by org — a user in multiple orgs will see their activity
    // from all of them combined here. (quiz_attempts does carry organization_id since
    // 20261028100000, but it is stamped from the assignment and is not the scope of a
    // personal read: the filter below is the caller's own user_id.) A content count below
    // is different: it answers for the active scope, so a NULL org means "personal", never
    // "any org" (#1785).
    const { data: attempts, error: attemptsError } = await supabase
      .from('quiz_attempts')
      .select(
        'id, score, total_questions, total_points, started_at, config, assignment_id, is_assignment_attempt',
      )
      .eq('user_id', ctx.userId)
      .order('started_at', { ascending: false });

    if (attemptsError) return toDbFailure(attemptsError);

    // A hidden assignment result must not leak through an aggregate either — a
    // single attempt would surface as avgScore = 100%. Hidden attempts stay in
    // `totalQuizzes` below: a count is not a result (#374).
    const hidden = await hiddenResultAssignmentIds(
      supabase,
      dbRows(attempts).map((attempt) => attempt.assignment_id),
    );
    if (isFailure(hidden)) return hidden;

    // An attempt is an assignment attempt because of the durable
    // `is_assignment_attempt` marker, never because `assignment_id` is set:
    // deleting the assignment nulls the FK, and the attempt must not turn into a
    // practice quiz (#1141, #657). A marker-true attempt with no surviving
    // assignment has no `show_results` left to honour, so it fails closed like
    // the dashboard: it stays taken (`totalQuizzes`) but contributes no result.
    const scoredAttempts = dbRows(attempts).filter((attempt) => {
      if (!attempt.is_assignment_attempt) return true;
      if (!attempt.assignment_id) return false;
      return !hidden.data.has(attempt.assignment_id);
    });

    // A practice score is correct answers over the *closed* questions only
    // (#329): `total_questions` counts open answers that can never be graded, so
    // dividing by it makes this page disagree with the review headline for the
    // same attempt (#619). Assignment attempts stay teacher-graded in points and
    // never enter this lookup.
    //
    // The count reads with the service role: a sealed item's `questions` row is hidden from the
    // caller (R1), so the caller's client would drop the whole attempt from the aggregate while
    // its score stays (#1596). The ids above came from `.eq('user_id', ctx.userId)`, so ownership
    // is already established; only counts leave this call.
    const gradable = await gradableQuestionCounts(
      createServiceClient(),
      scoredAttempts
        .filter((attempt) => !attempt.is_assignment_attempt)
        .map((attempt) => attempt.id),
    );
    if (isFailure(gradable)) return gradable;

    // Each attempt is normalised to its own max before averaging. A practice
    // attempt with no closed question has no denominator at all, so it is left
    // out of the score aggregates instead of being faked as 0 %.
    const gradedAttempts = scoredAttempts.flatMap((attempt) => {
      const total = attempt.is_assignment_attempt
        ? attemptTotal(attempt)
        : (gradable.data.get(attempt.id) ?? 0);
      return total > 0 ? [{ attempt, total }] : [];
    });

    const { data: practice, error: practiceError } = await supabase
      .from('flashcard_practice')
      .select('was_correct, practiced_at')
      .eq('user_id', ctx.userId)
      .order('practiced_at', { ascending: false });

    if (practiceError) return toDbFailure(practiceError);

    // Content counts answer for the active scope: without the conjunct, the
    // personal page counted the caller's org material too (#1785).
    let questionsCountQuery = supabase
      .from('questions')
      // `authenticated` holds a column grant, not `questions(*)` (#1180); a count
      // needs one column it may select.
      .select('id', { count: 'exact', head: true })
      .eq('created_by', ctx.userId)
      .neq('status', 'deleted');
    if (ctx.activeOrgId)
      questionsCountQuery = questionsCountQuery.eq('organization_id', ctx.activeOrgId);
    else questionsCountQuery = questionsCountQuery.is('organization_id', null);
    const { count: questionsCount, error: questionsCountError } = await questionsCountQuery;
    if (questionsCountError) return toDbFailure(questionsCountError);

    let decksQuery = supabase
      .from('flashcard_decks')
      .select('*', { count: 'exact', head: true })
      .eq('created_by', ctx.userId);
    if (ctx.activeOrgId) decksQuery = decksQuery.eq('organization_id', ctx.activeOrgId);
    else decksQuery = decksQuery.is('organization_id', null);
    const { count: decksCount, error: decksError } = await decksQuery;

    if (decksError) return toDbFailure(decksError);

    let flashcardsCountQuery = supabase
      .from('flashcards')
      .select('*', { count: 'exact', head: true })
      .eq('created_by', ctx.userId);
    if (ctx.activeOrgId)
      flashcardsCountQuery = flashcardsCountQuery.eq('organization_id', ctx.activeOrgId);
    else flashcardsCountQuery = flashcardsCountQuery.is('organization_id', null);
    const { count: flashcardsCount, error: flashcardsCountError } = await flashcardsCountQuery;

    if (flashcardsCountError) return toDbFailure(flashcardsCountError);

    // A due card is a content-derived count, and its definition belongs to the
    // practice queue: the same scope plus the `suspended_cards`, `suspended_decks`
    // and leech-rest exclusions. Counting review-state rows here made the
    // dashboard promise cards practice would not serve (#1815), so the count is
    // read from that one rule instead of restated.
    const due = await flashcardPracticeService.getDueCount(ctx, {});
    if (isFailure(due)) return due;
    const dueCount = due.data.count;

    const totalQuizzes = dbRows(attempts).length;
    // `null` = no attempt had a gradable denominator, so there is no result to
    // report. The UI renders `—` instead of a fabricated 0 % (#619). Clamped so a
    // score above its own max cannot report more than 100 %.
    const avgScore =
      gradedAttempts.length > 0
        ? Math.min(
            100,
            Math.max(
              0,
              Math.round(
                (gradedAttempts.reduce(
                  (sum, { attempt, total }) => sum + attempt.score / total,
                  0,
                ) /
                  gradedAttempts.length) *
                  100,
              ),
            ),
          )
        : null;
    // Highest per-attempt percentage. Unfinished attempts score 0, so they can
    // never raise the maximum; assignment attempts use total_points via
    // attemptTotal(), same basis as avgScore and attemptsOverTime.
    const bestScore =
      gradedAttempts.length > 0
        ? gradedAttempts.reduce(
            (best, { attempt, total }) => Math.max(best, percentageOf(attempt, total)),
            0,
          )
        : null;

    const flashcardCorrect = dbRows(practice).filter((p) => p.was_correct).length;
    const flashcardTotal = dbRows(practice).length;

    return success({
      totalQuizzes,
      avgScore,
      bestScore,
      totalQuestionsCreated: questionsCount ?? 0,
      flashcardsPracticed: flashcardTotal,
      flashcardAccuracy:
        flashcardTotal > 0 ? Math.round((flashcardCorrect / flashcardTotal) * 100) : 0,
      totalDecks: decksCount ?? 0,
      totalFlashcards: flashcardsCount ?? 0,
      dueToday: dueCount,
      // `started_at` has a `DEFAULT now()` but the column is nullable; an attempt
      // without a date cannot be plotted, so it is left out of the series.
      attemptsOverTime: gradedAttempts.flatMap(({ attempt, total }) =>
        attempt.started_at
          ? [
              {
                date: attempt.started_at,
                score: attempt.score,
                total,
                percentage: percentageOf(attempt, total),
              },
            ]
          : [],
      ),
    });
  }

  /**
   * Aggregated quiz performance for the caller's active organization.
   *
   * The attempt rows are tenant-stamped (`quiz_attempts.organization_id`, set by the trigger
   * from the assignment since 20261028100000), and the SELECT policy "Own or staff quiz
   * attempts" enforces the floor: the caller's own rows, or same-org rows when the caller
   * covers `stats.read`/`assignment.read`/`assignment.update` at group-or-wider scope or
   * authored the run (D-5e3). The org's student members (`member` role) are resolved here so
   * the aggregate is the class population; a caller whose own-scope `stats.read` does not
   * cover `group` (the system Member) reads no other learner's attempt and gets an empty
   * list rather than every attempt in the deployment.
   *
   * All attempts are aggregated, not just completed ones — `quiz_attempts` rows
   * are created when a quiz is started (`completed_at` stays null until submit),
   * so the row set is the "started" population and the completed/incomplete
   * split is what makes the completion rate meaningful:
   *
   * - `totalAttempts` — attempts started (quizzes the students opened)
   * - `avgScore` — mean of the per-attempt scores normalised to their own max
   *   (`total_points` for assignment attempts, `total_questions` for practice),
   *   over completed attempts only, so an abandoned attempt cannot drag it down
   * - `avgCompletionRate` — `round(completed / started * 100)`, integer 0–100
   */
  async getTeacherQuizStats(ctx: RequestContext): Promise<ServiceResult<TeacherQuizStatsItem[]>> {
    const supabase = await this.clientFactory();

    if (!ctx.activeOrgId || !ctx.orgRoleId) return success([]);

    const members = await learnerIds(supabase, ctx.activeOrgId);
    if (isFailure(members)) return members;

    const studentIds = members.data;
    if (studentIds.length === 0) return success([]);

    // Every learner of a large organization does not fit in one request URL
    // (#1780), so the ids are read in bounded chunks. One chunk can still hold
    // more attempts than PostgREST answers at once, so each chunk is paged; the
    // order over the primary key keeps the pages stable.
    const attempts: Array<{
      id: string;
      score: number;
      total_questions: number;
      total_points: number | null;
      started_at: string | null;
      completed_at: string | null;
      config: unknown;
      assignment_id: string | null;
    }> = [];

    for (const chunk of idChunks(studentIds)) {
      for (let from = 0; ; from += ATTEMPT_PAGE) {
        const { data, error } = await supabase
          .from('quiz_attempts')
          .select(
            'id, score, total_questions, total_points, started_at, completed_at, config, assignment_id',
          )
          .in('user_id', chunk)
          .order('id', { ascending: true })
          .range(from, from + ATTEMPT_PAGE - 1);

        if (error) return toDbFailure(error);

        const page = dbRows(data);
        attempts.push(...page);
        if (page.length < ATTEMPT_PAGE) break;
      }
    }

    // Assignment attempts never store `config.title` (`startAttempt` writes
    // only user/assignment/score columns), so a config-less row with an
    // `assignment_id` would otherwise render as „Quiz bez tytułu”. Their display
    // name comes from the assignment and, when it was built from a saved quiz,
    // from the quiz itself. Both lookups are scoped to the active org: a student
    // can belong to several orgs, and an attempt on another org's assignment must
    // not surface that org's names here (#207).
    const assignmentNames = new Map<string, string>();
    const assignmentIds = [
      ...new Set(
        attempts
          .map((row) => row.assignment_id)
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];

    if (assignmentIds.length > 0) {
      const assignments: Array<{ id: string; title: string; quiz_id: string | null }> = [];
      for (const chunk of idChunks(assignmentIds)) {
        const { data, error: assignmentsError } = await supabase
          .from('teacher_assignments')
          .select('id, title, quiz_id')
          .in('id', chunk)
          .eq('organization_id', ctx.activeOrgId);

        if (assignmentsError) return toDbFailure(assignmentsError);
        assignments.push(...dbRows(data));
      }

      const quizIds = [
        ...new Set(
          assignments
            .map((assignment) => assignment.quiz_id)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ];

      const quizNames = new Map<string, string>();
      for (const chunk of idChunks(quizIds)) {
        const { data: quizzes, error: quizzesError } = await supabase
          .from('quizzes')
          .select('id, name')
          .in('id', chunk)
          // Defence in depth: the ids already come from active-org assignments,
          // but the FK does not enforce same-org linkage.
          .eq('organization_id', ctx.activeOrgId);

        if (quizzesError) return toDbFailure(quizzesError);
        for (const quiz of dbRows(quizzes)) quizNames.set(quiz.id, quiz.name);
      }

      for (const assignment of assignments) {
        const name =
          (assignment.quiz_id ? quizNames.get(assignment.quiz_id) : undefined) ?? assignment.title;
        if (name) assignmentNames.set(assignment.id, name);
      }
    }

    const quizMap = new Map<
      string,
      { startedAttempts: number; completedAttempts: number; totalPercent: number }
    >();

    for (const row of attempts) {
      const config: unknown = row.config;
      // Precedence: an explicit stored title, then the quiz behind the
      // assignment, then the assignment title. Untitled rows stay null and the
      // UI supplies the localized label.
      const title =
        configTitle(config) ??
        (row.assignment_id ? assignmentNames.get(row.assignment_id) : undefined) ??
        null;
      const key = title ?? '';

      if (!quizMap.has(key)) {
        quizMap.set(key, { startedAttempts: 0, completedAttempts: 0, totalPercent: 0 });
      }

      const stats = quizMap.get(key)!;
      stats.startedAttempts += 1;
      // Started-but-unfinished attempts count in the denominator only.
      if (row.completed_at !== null) {
        stats.completedAttempts += 1;
        stats.totalPercent += attemptScorePercent(row);
      }
    }

    return success(
      Array.from(quizMap.entries()).map(([key, stats]) => ({
        id: key,
        title: key === '' ? null : key,
        totalAttempts: stats.startedAttempts,
        // Unrounded on purpose: both clients call Math.round, so keeping the
        // exact mean avoids double-rounding.
        avgScore: stats.completedAttempts > 0 ? stats.totalPercent / stats.completedAttempts : 0,
        // Rounded in the service: every entry has startedAttempts >= 1, so this
        // is a clean 0–100 integer and the clients' Math.round is a no-op.
        avgCompletionRate: Math.round((stats.completedAttempts / stats.startedAttempts) * 100),
      })),
    );
  }

  async getReviewForecast(
    ctx: RequestContext,
    days: number,
  ): Promise<ServiceResult<ReviewForecast>> {
    const filter = buildQueryFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success(buildReviewForecast([], days));

    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_review_forecast', {
      p_user_id: ctx.userId,
      p_days: days,
      p_created_by: filter.created_by ?? undefined,
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_personal_only: filter.organization_id_null === true,
    });
    if (error) return toDbFailure(error);

    return success(buildReviewForecast(data, days));
  }

  async getActivity(
    ctx: RequestContext,
    range?: string,
    startDate?: string,
    endDate?: string,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    let start: string;
    const end: string = endDate ?? new Date().toISOString().slice(0, 10);

    if (startDate) {
      start = startDate;
    } else if (range === '1y') {
      start = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    } else if (range === '30d') {
      start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    } else {
      start = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    }

    const { data: items, error } = await supabase
      .from('user_daily_activity')
      .select('*')
      .eq('user_id', ctx.userId)
      .gte('date', start)
      .lte('date', end)
      .order('date', { ascending: true });

    if (error) return toDbFailure(error);

    const { data: settings } = await supabase
      .from('user_study_settings')
      .select('daily_review_goal')
      .eq('user_id', ctx.userId)
      .maybeSingle();

    return success({
      items: dbRows(items),
      dailyReviewGoal: settings?.daily_review_goal ?? 0,
    });
  }

  async getWeakPoints(ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    // Step 1: Get all practice records for this user
    const { data: practice, error: practiceError } = await supabase
      .from('flashcard_practice')
      .select('flashcard_id, was_correct')
      .eq('user_id', ctx.userId);

    if (practiceError) return toDbFailure(practiceError);

    // Step 2: Build flashcard → deck lookup via direct deck_id
    const { data: flashcardsWithDecks, error: daError } = await supabase
      .from('flashcards')
      .select('id, deck_id, flashcard_decks(id, name)')
      .not('deck_id', 'is', null);

    if (daError) return toDbFailure(daError);

    const cardToDecks = new Map<string, Array<{ deckId: string; name: string }>>();
    for (const f of dbRows(flashcardsWithDecks)) {
      const decks = cardToDecks.get(f.id) ?? [];
      const deck = toOne(f.flashcard_decks);
      if (deck && typeof deck.name === 'string') {
        decks.push({ deckId: f.deck_id, name: deck.name });
        cardToDecks.set(f.id, decks);
      }
    }

    const deckMap = new Map<string, { name: string; total: number; correct: number }>();
    for (const p of dbRows(practice)) {
      // `flashcard_practice.flashcard_id` is nullable (`ON DELETE SET NULL`); no
      // card means no deck to blame, which is what the missing map entry gave.
      if (!p.flashcard_id) continue;
      const decks = cardToDecks.get(p.flashcard_id) ?? [];
      for (const d of decks) {
        const entry = deckMap.get(d.deckId) ?? { name: d.name, total: 0, correct: 0 };
        entry.total++;
        if (p.was_correct) entry.correct++;
        deckMap.set(d.deckId, entry);
      }
    }

    const weakDecksResult = [...deckMap.entries()]
      .map(([deckId, stats]) => ({
        deckId,
        name: stats.name,
        accuracy: Math.round((stats.correct / Math.max(stats.total, 1)) * 100),
        totalAttempts: stats.total,
      }))
      .filter((d) => d.totalAttempts >= 5)
      .toSorted((a, b) => a.accuracy - b.accuracy)
      .slice(0, 5);

    // Step 3: Build flashcard → topic lookup
    const { data: topicAssignments, error: taError } = await supabase.from(
      'flashcard_topic_assignments',
    ).select(`
        flashcard_id,
        topic_id,
        topics(name)
      `);

    if (taError) return toDbFailure(taError);

    const cardToTopics = new Map<string, Array<{ topicId: string; name: string }>>();
    for (const a of dbRows(topicAssignments)) {
      const topics = cardToTopics.get(a.flashcard_id) ?? [];
      const topic = toOne(a.topics);
      const topicName = typeof topic?.name === 'string' ? topic.name : 'Unknown';
      topics.push({ topicId: a.topic_id, name: topicName });
      cardToTopics.set(a.flashcard_id, topics);
    }

    const topicMap = new Map<string, { name: string; total: number; correct: number }>();
    for (const p of dbRows(practice)) {
      // `flashcard_practice.flashcard_id` is nullable (`ON DELETE SET NULL`); no
      // card means no topic to blame, which is what the missing map entry gave.
      if (!p.flashcard_id) continue;
      const topics = cardToTopics.get(p.flashcard_id) ?? [];
      for (const t of topics) {
        const entry = topicMap.get(t.topicId) ?? { name: t.name, total: 0, correct: 0 };
        entry.total++;
        if (p.was_correct) entry.correct++;
        topicMap.set(t.topicId, entry);
      }
    }

    const weakTopicsResult = [...topicMap.entries()]
      .map(([topicId, stats]) => ({
        topicId,
        name: stats.name,
        accuracy: Math.round((stats.correct / Math.max(stats.total, 1)) * 100),
        totalAttempts: stats.total,
      }))
      .filter((t) => t.totalAttempts >= 5)
      .toSorted((a, b) => a.accuracy - b.accuracy)
      .slice(0, 5);

    return success({ weakDecks: weakDecksResult, weakTopics: weakTopicsResult });
  }

  /**
   * Per-group results of the learners in the caller's groups of the active organization
   * (teacher dashboard, #654). Aggregated in SQL: the answer volume is per class and
   * PostgREST would cut it at 1000 rows.
   * `days` is the lookback in days (default 30, clamped by the RPC to 1–365).
   * With no active organization or a null RPC result, returns empty groups and zero totals.
   * Database response errors become failure results; rejected client or RPC calls propagate.
   */
  async getTeacherGroupPerformance(
    ctx: RequestContext,
    days = 30,
  ): Promise<ServiceResult<TeacherGroupPerformance>> {
    if (!ctx.activeOrgId) return success(EMPTY_GROUP_PERFORMANCE);

    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_teacher_group_performance', {
      p_user_id: ctx.userId,
      p_organization_id: ctx.activeOrgId,
      p_days: days,
    });

    if (error) return toDbFailure(error);
    const parsed = TeacherGroupPerformanceSchema.safeParse(data);
    if (!parsed.success) warn('teacher group-performance RPC payload failed validation');
    return success(parsed.success ? parsed.data : EMPTY_GROUP_PERFORMANCE);
  }

  /**
   * Returns the latest completed attempts of the caller's learners and open reports addressed
   * to the caller in the active organization, newest first. `limit` defaults to 10 and is
   * clamped by the RPC to 1–50. No active organization or a null RPC result yields an empty list.
   * Database response errors become failure results; rejected client or RPC calls propagate.
   */
  async getTeacherActivityFeed(
    ctx: RequestContext,
    limit = 10,
  ): Promise<ServiceResult<TeacherFeedItem[]>> {
    if (!ctx.activeOrgId) return success([]);

    const supabase = await this.clientFactory();
    const { data, error } = await supabase.rpc('get_teacher_activity_feed', {
      p_user_id: ctx.userId,
      p_organization_id: ctx.activeOrgId,
      p_limit: limit,
    });

    if (error) return toDbFailure(error);
    const parsed = TeacherFeedSchema.safeParse(data);
    if (!parsed.success) warn('teacher activity-feed RPC payload failed validation');
    return success(parsed.success ? parsed.data : []);
  }
}
export const statsService = wrapService(new StatsService(createClient), 'stats.service');
