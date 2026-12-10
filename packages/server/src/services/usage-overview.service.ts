import { AccountType, LIMIT_KEYS, type LimitKey, LIMITS, type RequestContext } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbTotal } from '@studiq/server/lib/supabase/rows';
import {
  countOwned,
  countQuizAttemptsToday,
  nextUtcDayStart,
  type OwnedTable,
} from '@studiq/server/lib/usage-counters';
import type { UsageRow } from '@studiq/server/models/usage.model';
import { entitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { AI_TOKENS_LIMIT_KEY, limitsResolver } from '@studiq/server/services/limits';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

type Reading = { used: number; resetsAt?: string | null };

export class UsageOverviewService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /** One row for each limit that applies to the caller. A limit of `0` is not included. */
  async overview(ctx: RequestContext): Promise<ServiceResult<UsageRow[]>> {
    const supabase = await this.clientFactory();
    const { limits, limitSources } = await entitlementResolver.resolveEntitlements(ctx);

    const orgCount = async (table: 'groups' | 'org_members'): Promise<Reading> => {
      const orgId = ctx.activeOrgId;
      if (orgId === null) return { used: 0 };
      const { count } = await supabase
        .from(table)
        .select('organization_id', { count: 'exact', head: true })
        .eq('organization_id', orgId);
      return { used: dbTotal(count) };
    };
    const owned = async (table: OwnedTable): Promise<Reading> => ({
      used: await countOwned(supabase, ctx, table),
    });

    const readers: Record<LimitKey, () => Promise<Reading>> = {
      max_flashcards: () => owned('flashcards'),
      max_decks: () => owned('flashcard_decks'),
      max_questions: () => owned('questions'),
      max_question_banks: () => owned('question_banks'),
      max_quiz_attempts_per_day: async () => ({
        used: await countQuizAttemptsToday(supabase, ctx),
        resetsAt: nextUtcDayStart(),
      }),
      max_ai_tokens_per_month: async () => {
        const { member } = await limitsResolver.getUsage(ctx, AI_TOKENS_LIMIT_KEY);
        return { used: member.month.used, resetsAt: member.month.resetsAt };
      },
      max_students: () => orgCount('org_members'),
      max_groups: () => orgCount('groups'),
    };

    const rows = await Promise.all(
      LIMIT_KEYS.map(async (key) => {
        const { scope } = LIMITS[key];
        const source = limitSources[key];
        const limit = limits[key];
        // A missing record entry and `0` both mean "no capacity": no row.
        if (!source || !limit) return [];
        // The capacity of the organisation is the concern of its managers.
        if (scope === 'org' && ctx.accountType !== AccountType.MANAGER) return [];
        const { used, resetsAt = null } = await readers[key]();
        return [{ key, scope, used, limit, source, resetsAt }];
      }),
    );
    return success(rows.flat());
  }
}

export const usageOverviewService = wrapService(
  new UsageOverviewService(createClient),
  'usage-overview.service',
);
