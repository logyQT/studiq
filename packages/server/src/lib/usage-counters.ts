import type { RequestContext } from '@studiq/authz';
import { ownScopedQuery } from '@studiq/server/lib/query-list';
import { dbTotal } from '@studiq/server/lib/supabase/rows';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/**
 * The counts that the plan limits are checked against (#1331). A create and the usage overview
 * read the same function, so the number on screen is the number that blocks.
 */

export type OwnedTable = 'flashcards' | 'flashcard_decks' | 'questions' | 'question_banks';

/**
 * Content rows of the caller. Inside an org only that org's rows count, so personal content
 * never uses the capacity of an org plan (#233); outside an org only the personal
 * (`organization_id IS NULL`) rows count, so org content never uses the personal plan (#1710).
 * A deleted question does not count.
 */
export async function countOwned(
  supabase: SupabaseClient<Database>,
  ctx: RequestContext,
  table: OwnedTable,
): Promise<number> {
  // `id` and not `*`: `*` needs SELECT on the revoked `model_answer` column (#1173).
  const query =
    table === 'questions'
      ? supabase.from(table).select('id', { count: 'exact', head: true }).neq('status', 'deleted')
      : supabase.from(table).select('*', { count: 'exact', head: true });

  const { count } = await ownScopedQuery(query, ctx);
  return dbTotal(count);
}

/** Start of the current UTC day: the window of the daily practice-quiz quota. */
function utcDayStart(): Date {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  return start;
}

export function nextUtcDayStart(): string {
  return new Date(utcDayStart().getTime() + 86_400_000).toISOString();
}

/** Practice quizzes started today. An assignment attempt has its own cap (#657). */
export async function countQuizAttemptsToday(
  supabase: SupabaseClient<Database>,
  ctx: RequestContext,
): Promise<number> {
  const { count } = await supabase
    .from('quiz_attempts')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', ctx.userId)
    .eq('is_assignment_attempt', false)
    .gte('started_at', utcDayStart().toISOString());
  return dbTotal(count);
}
