import type { RequestContext } from '@studiq/authz';
import { reviewState } from '@studiq/server/lib/assignment-visibility';
import { gradableQuestionCounts } from '@studiq/server/lib/gradable-questions';
import { wrapService } from '@studiq/server/lib/observability';
import { isRecord } from '@studiq/server/lib/record';
import { isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  ResumeDeck,
  ResumeQuiz,
  StudentActivityItem,
  StudentOverview,
} from '@studiq/server/models/student-overview.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

const DAY_MS = 24 * 60 * 60 * 1000;
/** An unfinished practice quiz older than this is abandoned, not something to resume. */
const RESUME_WINDOW_DAYS = 7;
const ACTIVITY_LIMIT = 8;

/**
 * The queries below filter on these timestamps (`started_at >= …`,
 * `completed_at is not null`), so the predicates turn the nullable generated
 * column into the non-null type the dashboard models use.
 */
function hasStartedAt<T extends { started_at: string | null }>(
  row: T,
): row is T & { started_at: string } {
  return row.started_at !== null;
}

function hasCompletedAt<T extends { completed_at: string | null }>(
  row: T,
): row is T & { completed_at: string } {
  return row.completed_at !== null;
}

/** The columns of `flashcard_study_sessions` the resume link reads. */
type StudySessionRow = {
  completed_at: string;
  deck_ids: string[] | null;
};

function configTitle(config: unknown): string | null {
  if (!isRecord(config)) return null;
  const title = config.title;
  return typeof title === 'string' && title !== '' ? title : null;
}

/**
 * Questions answered so far in an unfinished attempt. An open attempt keeps its answers in the
 * `draft_answers` column (autosave); `student_answers` only gets rows when it is submitted.
 */
export function countDraftAnswers(draft: unknown): number {
  if (!isRecord(draft) || Array.isArray(draft)) return 0;
  return Object.values(draft).filter((entry) => {
    if (!isRecord(entry)) return false;
    const { selected_answer_id: selected, text_answer: text } = entry;
    return (
      (typeof selected === 'string' && selected !== '') ||
      (typeof text === 'string' && text.trim() !== '')
    );
  }).length;
}

/**
 * Score as a percentage, 0-100, on the same denominator the review page and /app/stats use:
 * an assignment is in points, a practice quiz is correct answers over the closed (gradable)
 * questions (#329, #619). `null` when there is no denominator, instead of a made-up 0 %.
 *
 * An assignment attempt is told apart by the durable `is_assignment_attempt` marker, never by
 * `assignment_id`: deleting the assignment nulls the FK, and the attempt must not turn into a
 * practice quiz (#1141, #657).
 */
function scorePercent(
  row: {
    is_assignment_attempt: boolean;
    total_points: number | null;
    total_questions: number;
    score: number | null;
  },
  gradable: number | undefined,
): number | null {
  const max = row.is_assignment_attempt
    ? (row.total_points ?? row.total_questions)
    : (gradable ?? 0);
  if (max <= 0) return null;
  return Math.round(Math.min(100, Math.max(0, ((row.score ?? 0) / max) * 100)));
}

/**
 * The personalised part of the student dashboard (#655): what to continue, what was done
 * today, and the latest activity. Everything is the caller's own data, read through the
 * request client so RLS stays the floor.
 */
export class StudentOverviewService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /** The newest session whose first deck is readable in the active org. */
  private async findLatestResumeDeck(
    supabase: SupabaseClient<Database>,
    sessionRows: StudySessionRow[],
  ): Promise<ResumeDeck | null> {
    const latestDeckId = sessionRows.find((s) => (s.deck_ids ?? []).length > 0)?.deck_ids?.[0];
    if (!latestDeckId) return null;
    const { data: deckRow } = await supabase
      .from('flashcard_decks')
      .select('id, name')
      .eq('id', latestDeckId)
      .maybeSingle();
    const session = sessionRows.find((s) => s.deck_ids?.[0] === latestDeckId);
    // A deleted deck (or one the student can no longer read) is simply not offered.
    if (!deckRow || !session) return null;
    return { deckId: deckRow.id, name: deckRow.name, lastStudiedAt: session.completed_at };
  }

  /**
   * The newest session whose first deck is a NULL-org row. The personal scope
   * never links to an org deck (#1777/#1785), so an org session is skipped and
   * the next personal one is offered instead.
   */
  private async findPersonalResumeDeck(
    supabase: SupabaseClient<Database>,
    sessionRows: StudySessionRow[],
    userId: string,
  ): Promise<ResumeDeck | null> {
    const candidates = [
      ...new Set(
        sessionRows
          .map((s) => (s.deck_ids ?? [])[0])
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    if (candidates.length === 0) return null;

    const { data: decks } = await supabase
      .from('flashcard_decks')
      .select('id, name')
      .in('id', candidates)
      .is('organization_id', null)
      // RLS already hides another author's deck; the scope is stated, not inferred.
      .eq('created_by', userId);
    const byId = new Map((decks ?? []).map((d) => [d.id, d]));

    for (const session of sessionRows) {
      const deckId = (session.deck_ids ?? [])[0];
      const deck = deckId ? byId.get(deckId) : undefined;
      if (deckId && deck) {
        return { deckId: deck.id, name: deck.name, lastStudiedAt: session.completed_at };
      }
    }
    return null;
  }

  async getOverview(
    ctx: RequestContext,
    now = new Date(),
  ): Promise<ServiceResult<StudentOverview>> {
    const supabase = await this.clientFactory();
    const today = now.toISOString().slice(0, 10);
    const resumeSince = new Date(now.getTime() - RESUME_WINDOW_DAYS * DAY_MS).toISOString();

    const [open, sessions, completed, daily] = await Promise.all([
      supabase
        .from('quiz_attempts')
        .select('id, total_questions, started_at, config, draft_answers')
        .eq('user_id', ctx.userId)
        .is('completed_at', null)
        // The durable marker, not `assignment_id`: it is NULL on an assignment attempt whose
        // assignment was deleted (#657).
        .eq('is_assignment_attempt', false)
        .gte('started_at', resumeSince)
        .order('started_at', { ascending: false })
        .limit(1),
      supabase
        .from('flashcard_study_sessions')
        .select('completed_at, cards_studied, deck_ids')
        .eq('user_id', ctx.userId)
        .order('completed_at', { ascending: false })
        .limit(ACTIVITY_LIMIT),
      supabase
        .from('quiz_attempts')
        .select(
          'id, score, total_questions, total_points, completed_at, is_assignment_attempt, config, teacher_assignments(id, title, show_results, status, closed_at, deadline)',
        )
        .eq('user_id', ctx.userId)
        .not('completed_at', 'is', null)
        .order('completed_at', { ascending: false })
        .limit(ACTIVITY_LIMIT),
      supabase
        .from('user_daily_activity')
        .select('reviews_count')
        .eq('user_id', ctx.userId)
        .eq('date', today)
        .maybeSingle(),
    ]);

    for (const result of [open, sessions, completed, daily]) {
      if (result.error) return toDbFailure(result.error);
    }

    const [openRow] = (open.data ?? []).filter(hasStartedAt);
    const quiz: ResumeQuiz | null = openRow
      ? {
          attemptId: openRow.id,
          title: configTitle(openRow.config),
          answered: countDraftAnswers(openRow.draft_answers),
          total: openRow.total_questions,
          startedAt: openRow.started_at,
        }
      : null;

    const sessionRows = (sessions.data ?? []).filter(hasCompletedAt);
    const deck =
      ctx.activeOrgId == null
        ? await this.findPersonalResumeDeck(supabase, sessionRows, ctx.userId)
        : await this.findLatestResumeDeck(supabase, sessionRows);

    const completedRows = (completed.data ?? []).filter(hasCompletedAt);
    // Counted with the service role: a sealed item's `questions` row is hidden from the caller
    // (R1), so the caller's client would lose the denominator and report a completed practice quiz
    // with no score while the item is sealed (#1596). The ids above came from
    // `.eq('user_id', ctx.userId)`, so ownership is already established; only counts leave this
    // call.
    const gradable = await gradableQuestionCounts(
      createServiceClient(),
      completedRows.filter((a) => !a.is_assignment_attempt).map((a) => a.id),
    );
    if (isFailure(gradable)) return gradable;

    const activity: StudentActivityItem[] = [
      ...sessionRows.map((s): StudentActivityItem => ({
        kind: 'flashcards_studied',
        at: s.completed_at,
        title: null,
        cardsStudied: s.cards_studied,
        scorePct: null,
        attemptId: null,
        assignmentId: null,
        reviewUnlocked: false,
      })),
      ...completedRows.map((a): StudentActivityItem => {
        const isAssignment = a.is_assignment_attempt;
        // A teacher may withhold the result of an assignment; the dashboard must not leak it. An
        // assignment that was deleted has no `show_results` left to honour, so it stays withheld.
        // A cancelled run has no reveal at all (see `reviewState`), so it has no percentage (#1519).
        const hidden = isAssignment && reviewState(a.teacher_assignments, now) === 'hidden';
        // The student routes serve only a published assignment. `reviewState` does not reject a
        // draft, so this check is necessary for both links.
        const published =
          isAssignment && a.teacher_assignments?.status === 'published'
            ? a.teacher_assignments
            : null;
        return {
          kind: isAssignment ? 'assignment_submitted' : 'quiz_completed',
          at: a.completed_at,
          title: a.teacher_assignments?.title ?? configTitle(a.config),
          cardsStudied: null,
          scorePct: hidden ? null : scorePercent(a, gradable.data.get(a.id)),
          attemptId: a.id,
          assignmentId: published?.id ?? null,
          reviewUnlocked: reviewState(published, now) === 'open',
        };
      }),
    ]
      .toSorted((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, ACTIVITY_LIMIT);

    return success({
      resume: { quiz, deck },
      reviewedToday: daily.data?.reviews_count ?? 0,
      activity,
    });
  }
}

export const studentOverviewService = wrapService(
  new StudentOverviewService(createClient),
  'student-overview.service',
);
