import type { RequestContext } from '@studiq/authz';
import { idChunks } from '@studiq/server/lib/id-chunks';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import type {
  ActivityQuery,
  ClassActivityResponse,
  DailyActivityPoint,
  MetricComparison,
  StudentActivityRow,
} from '@studiq/server/models/activity.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/** PostgREST answers at most `api.max_rows` (1000) rows, so the read is paged. */
const ACTIVITY_PAGE = 1000;

export class ActivityService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async getClassActivity(
    ctx: RequestContext,
    query: ActivityQuery,
  ): Promise<ServiceResult<ClassActivityResponse>> {
    const supabase = await this.clientFactory();
    const orgId = ctx.activeOrgId;

    if (!orgId) return failure('FORBIDDEN');

    const rangeDays = query.range === '7d' ? 7 : query.range === '30d' ? 30 : 90;
    const now = new Date();
    const rangeStart = new Date(now.getTime() - rangeDays * 24 * 60 * 60 * 1000);
    const prevRangeStart = new Date(rangeStart.getTime() - rangeDays * 24 * 60 * 60 * 1000);

    const { data: studentMembers, error: memberError } = await supabase
      .from('org_members')
      .select('user_id, org_roles!inner(name)')
      .eq('organization_id', orgId)
      .eq('org_roles.name', 'member');

    if (memberError) return toDbFailure(memberError);
    const studentIds = studentMembers.map((m: { user_id: string }) => m.user_id);
    if (studentIds.length === 0) {
      return success({
        summary: this.emptySummary(),
        dailyActivity: [],
        students: [],
      });
    }

    // Every learner of a large organization does not fit in one request URL
    // (#1780), so the ids are read in bounded chunks. One chunk of daily rows
    // can still be more than PostgREST answers at once, so that read is paged.
    const profiles: Array<{ id: string; email: string; full_name: string | null }> = [];
    for (const chunk of idChunks(studentIds)) {
      const { data, error: profilesError } = await supabase
        .from('profiles')
        .select('id, email, full_name')
        .in('id', chunk);

      if (profilesError) return toDbFailure(profilesError);
      profiles.push(...data);
    }

    const profileMap = new Map(
      profiles.map((p: { id: string; email: string; full_name: string | null }) => [p.id, p]),
    );

    const activity: Array<{
      user_id: string;
      date: string;
      reviews_count: number;
      reviews_correct: number;
      quizzes_count: number;
      quizzes_score: number;
      quizzes_total: number;
    }> = [];
    for (const chunk of idChunks(studentIds)) {
      for (let from = 0; ; from += ACTIVITY_PAGE) {
        const { data, error } = await supabase
          .from('user_daily_activity')
          .select(
            'user_id, date, reviews_count, reviews_correct, quizzes_count, quizzes_score, quizzes_total',
          )
          .in('user_id', chunk)
          .gte('date', prevRangeStart.toISOString().slice(0, 10))
          .lte('date', now.toISOString().slice(0, 10))
          // A total order keeps the pages stable: the table has no single
          // unique column in this projection.
          .order('user_id', { ascending: true })
          .order('date', { ascending: true })
          .range(from, from + ACTIVITY_PAGE - 1);

        // A failed page is not the end of the class: returning the pages read so
        // far would under-report every number below.
        if (error) return toDbFailure(error);

        const page = dbRows(data);
        activity.push(...page);
        if (page.length < ACTIVITY_PAGE) break;
      }
    }

    const currentRows = activity.filter((r) => new Date(r.date) >= rangeStart);
    const previousRows = activity.filter(
      (r) => new Date(r.date) >= prevRangeStart && new Date(r.date) < rangeStart,
    );

    const summary = this.computeSummary(currentRows, previousRows, studentIds.length);

    const dailyActivity = this.computeDailyActivity(currentRows, rangeDays);

    const students = await this.computeStudentActivity(
      supabase,
      studentIds,
      profileMap,
      currentRows,
      rangeStart,
    );
    if (isFailure(students)) return failure(students.error);

    return success({ summary, dailyActivity, students: students.data });
  }

  private emptySummary() {
    return {
      activeStudents: { current: 0, previous: 0 },
      totalPractices: { current: 0, previous: 0 },
      avgAccuracy: { current: 0, previous: 0 },
      totalQuizzes: { current: 0, previous: 0 },
    };
  }

  private computeSummary(
    currentRows: Array<{
      user_id: string;
      reviews_count: number;
      reviews_correct: number;
      quizzes_count: number;
    }>,
    previousRows: Array<{
      user_id: string;
      reviews_count: number;
      reviews_correct: number;
      quizzes_count: number;
    }>,
    _totalStudents: number,
  ): {
    activeStudents: MetricComparison;
    totalPractices: MetricComparison;
    avgAccuracy: MetricComparison;
    totalQuizzes: MetricComparison;
  } {
    const currentActive = new Set(currentRows.map((r) => r.user_id)).size;
    const previousActive = new Set(previousRows.map((r) => r.user_id)).size;

    const currentPractices = currentRows.reduce((s, r) => s + r.reviews_count, 0);
    const previousPractices = previousRows.reduce((s, r) => s + r.reviews_count, 0);

    const currentCorrect = currentRows.reduce((s, r) => s + r.reviews_correct, 0);
    const previousCorrect = previousRows.reduce((s, r) => s + r.reviews_correct, 0);

    const currentAccuracy =
      currentPractices > 0 ? Math.round((currentCorrect / currentPractices) * 100) : 0;
    const previousAccuracy =
      previousPractices > 0 ? Math.round((previousCorrect / previousPractices) * 100) : 0;

    const currentQuizzes = currentRows.reduce((s, r) => s + r.quizzes_count, 0);
    const previousQuizzes = previousRows.reduce((s, r) => s + r.quizzes_count, 0);

    return {
      activeStudents: { current: currentActive, previous: previousActive },
      totalPractices: { current: currentPractices, previous: previousPractices },
      avgAccuracy: { current: currentAccuracy, previous: previousAccuracy },
      totalQuizzes: { current: currentQuizzes, previous: previousQuizzes },
    };
  }

  private computeDailyActivity(
    rows: Array<{ user_id: string; date: string; reviews_count: number }>,
    rangeDays: number,
  ): DailyActivityPoint[] {
    const byDate = new Map<string, { reviews: number; users: Set<string> }>();

    for (const r of rows) {
      const entry = byDate.get(r.date) || { reviews: 0, users: new Set<string>() };
      entry.reviews += r.reviews_count;
      entry.users.add(r.user_id);
      byDate.set(r.date, entry);
    }

    const result: DailyActivityPoint[] = [];
    for (let i = rangeDays - 1; i >= 0; i--) {
      const date = new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const entry = byDate.get(date);
      result.push({
        date,
        reviews: entry?.reviews ?? 0,
        activeStudents: entry?.users.size ?? 0,
      });
    }
    return result;
  }

  private async computeStudentActivity(
    supabase: SupabaseClient<Database>,
    studentIds: string[],
    profileMap: Map<string, { id: string; email: string; full_name: string | null }>,
    currentRows: Array<{
      user_id: string;
      reviews_count: number;
      reviews_correct: number;
      quizzes_count: number;
    }>,
    _rangeStart: Date,
  ): Promise<ServiceResult<StudentActivityRow[]>> {
    // The read is bounded per chunk, and it stops as soon as every learner of
    // the chunk has a last-active value: the rows arrive newest first, so the
    // first row of a user is the one that matters. A learner with no practice at
    // all never leaves `missing`, so each request asks only for the learners
    // still missing: satisfied learners drop out, and a chunk of no-practice
    // learners answers an empty page after one request instead of walking the
    // chunk's whole practice history.
    const lastActiveMap = new Map<string, string>();
    for (const chunk of idChunks(studentIds)) {
      const missing = new Set(chunk);
      while (missing.size > 0) {
        const { data: lastPractice, error: lastPracticeError } = await supabase
          .from('flashcard_practice')
          .select('user_id, practiced_at, id')
          .in('user_id', [...missing])
          // A total order: `practiced_at` defaults to `now()`, so rows written in
          // one statement share it and `(practiced_at, user_id)` is not unique.
          // The primary key breaks that tie, so a page boundary can neither
          // repeat nor skip a row. Newest first, so the first row of a learner
          // is that learner's last practice.
          .order('practiced_at', { ascending: false })
          .order('user_id', { ascending: true })
          .order('id', { ascending: true })
          .range(0, ACTIVITY_PAGE - 1);

        if (lastPracticeError) return toDbFailure(lastPracticeError);

        const page = dbRows(lastPractice);
        let removed = 0;
        for (const row of page) {
          // A practice row without a user or a timestamp carries no "last active" answer.
          if (!row.user_id || !row.practiced_at) continue;
          if (!lastActiveMap.has(row.user_id)) {
            lastActiveMap.set(row.user_id, row.practiced_at);
            missing.delete(row.user_id);
            removed += 1;
          }
        }
        // A full page that removes no learner cannot move the read forward: the
        // next request asks for the same ids and repeats the same rows.
        if (page.length < ACTIVITY_PAGE || removed === 0) break;
      }
    }

    const studentActivityMap = new Map<
      string,
      { practices: number; correct: number; quizzes: number }
    >();
    for (const r of currentRows) {
      const entry = studentActivityMap.get(r.user_id) || { practices: 0, correct: 0, quizzes: 0 };
      entry.practices += r.reviews_count;
      entry.correct += r.reviews_correct;
      entry.quizzes += r.quizzes_count;
      studentActivityMap.set(r.user_id, entry);
    }

    return success(
      studentIds.map((id) => {
        const profile = profileMap.get(id);
        const lastActive = lastActiveMap.get(id) ?? null;
        const activity = studentActivityMap.get(id) || { practices: 0, correct: 0, quizzes: 0 };
        const accuracy =
          activity.practices > 0 ? Math.round((activity.correct / activity.practices) * 100) : null;

        let status: 'active' | 'recent' | 'check_in';
        if (!lastActive) {
          status = 'check_in';
        } else {
          const lastDate = new Date(lastActive);
          const diffDays = (Date.now() - lastDate.getTime()) / (24 * 60 * 60 * 1000);
          if (diffDays < 1) status = 'active';
          else if (diffDays < 7) status = 'recent';
          else status = 'check_in';
        }

        return {
          id,
          name: profile?.full_name ?? profile?.email.split('@')[0] ?? 'Unknown',
          email: profile?.email ?? '',
          lastActive,
          practices7d: activity.practices,
          accuracy7d: accuracy,
          quizzes7d: activity.quizzes,
          status,
        };
      }),
    );
  }
}
export const activityService = wrapService(new ActivityService(createClient), 'activity.service');
