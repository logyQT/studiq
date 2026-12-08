import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

/** PostgREST answers at most `api.max_rows` (1000) rows, so the roster is paged. */
export const LEARNER_PAGE = 1000;

/**
 * Every learner (`member` role) of an organization, as user ids.
 *
 * A single unpaged read answers at most 1,000 rows, so a class of 1,155
 * learners silently lost 155 of them from every teacher aggregate (#1786).
 * `joined_at` is not unique, so `user_id` makes the order total: a page
 * boundary can neither repeat nor skip a member (#1715).
 *
 * A failed page fails the whole read. Returning the pages collected so far
 * would under-report the class, which is the defect this helper exists to
 * prevent.
 */
export async function learnerIds(
  supabase: SupabaseClient<Database>,
  organizationId: string,
): Promise<ServiceResult<string[]>> {
  const ids: string[] = [];

  for (let from = 0; ; from += LEARNER_PAGE) {
    const { data, error } = await supabase
      .from('org_members')
      .select('user_id, org_roles!inner(name)')
      .eq('organization_id', organizationId)
      .eq('org_roles.name', 'member')
      .order('joined_at', { ascending: false })
      .order('user_id', { ascending: true })
      .range(from, from + LEARNER_PAGE - 1);

    if (error) return toDbFailure(error);

    const page = dbRows(data);
    ids.push(...page.map((member) => member.user_id));
    if (page.length < LEARNER_PAGE) break;
  }

  return success(ids);
}
