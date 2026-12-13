import type { RequestContext } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { isRecord } from '@studiq/server/lib/record';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createTtlCache } from '@studiq/server/lib/ttl-cache';
import type { TtlCache } from '@studiq/server/lib/ttl-cache';
import type { StudentInsights } from '@studiq/server/models/student-insights.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * `get_student_insights` returns `jsonb`, so the generated type is `Json`. This
 * predicate asserts the shape the SQL function builds (see
 * `99_rpc_functions.sql`) before it is served as `StudentInsights`.
 */
function isStudentInsights(value: unknown): value is StudentInsights {
  if (!isRecord(value) || Array.isArray(value)) return false;
  const candidate = value;
  return (
    typeof candidate.days === 'number' &&
    typeof candidate.studyTime === 'object' &&
    candidate.studyTime !== null &&
    Array.isArray(candidate.mastery) &&
    Array.isArray(candidate.retention)
  );
}

function emptyInsights(days: number): StudentInsights {
  return {
    days,
    studyTime: { totalMs: 0, activeDays: 0, avgMsPerActiveDay: 0, byDay: [], byWeekday: [] },
    mastery: [],
    retention: [],
  };
}

/**
 * Read-only per user and window, and measuring it costs seconds, so a minute of
 * staleness is a fair trade (#657). The exported singleton holds this cache for
 * the life of the process, so every request in a warm instance reuses it.
 *
 * A key is one user and one window. `days` is caller-controlled, so the bound is
 * entries, not users: one caller can occupy several windows.
 */
function createInsightsCache(): TtlCache<StudentInsights> {
  return createTtlCache({ ttlMs: 60_000, maxEntries: 1_000 });
}

const insightsCache = createInsightsCache();

/**
 * Study time, topic mastery and the retention curve of the caller (#657). The numbers are
 * aggregated in SQL (`get_student_insights`, the caller's own rows only) because they span
 * every review and answer of the window.
 */
export class StudentInsightsService {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    private cache: TtlCache<StudentInsights> = createInsightsCache(),
  ) {}

  async getInsights(ctx: RequestContext, days = 30): Promise<ServiceResult<StudentInsights>> {
    const key = `${ctx.userId}:${days}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return success(cached);

    const supabase = await this.clientFactory();

    const { data, error } = await supabase.rpc('get_student_insights', {
      p_user_id: ctx.userId,
      p_days: days,
    });

    if (error) return toDbFailure(error);

    // A null or unexpected payload reports "nothing measured" for the requested
    // window instead of a shape the client cannot read. It is not cached: only a
    // payload the shape check accepts is served for the next minute.
    if (!isStudentInsights(data)) {
      return success(emptyInsights(days));
    }

    // Only a validated payload is kept, so a transient unreadable answer and a
    // database error both retry on the next request.
    this.cache.set(key, data);
    return success(data);
  }
}

export const studentInsightsService = wrapService(
  new StudentInsightsService(createClient, insightsCache),
  'student-insights.service',
);
