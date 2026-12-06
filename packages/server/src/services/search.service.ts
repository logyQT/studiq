import { AccountType, type RequestContext } from '@studiq/authz';
import { accessibleFilter, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { SearchResult } from '@studiq/server/models/search.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

export class SearchService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  async search(q: string, ctx: RequestContext, limit = 10): Promise<ServiceResult<SearchResult[]>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success([]);

    // `search_flashcards` reads a NULL `p_organization_id` as "any org", so the
    // personal scope's `organization_id IS NULL` conjunct travels as its own
    // flag (#1711). Without it the answer also holds org rows the caller
    // created, and a full `result_limit` hides the personal ones.
    const personal = filter.organization_id_null === true;

    // `undefined` omits the argument, so PostgREST applies the SQL `DEFAULT NULL`
    // — the same "no filter" value an explicit NULL would send.
    let p_user_id: string | undefined = filter.created_by;
    const p_organization_id: string | undefined = personal ? undefined : filter.organization_id;

    // A group filter is an `or` tree the RPC cannot read; keep its own-rows half.
    if (filter.or) p_user_id = ctx.userId;

    const { data, error } = await supabase.rpc('search_flashcards', {
      search_query: q,
      result_limit: limit,
      p_user_id,
      p_organization_id,
      p_personal_only: personal,
    });

    if (error) return toDbFailure(error);

    const rows = dbRows(data);
    if (rows.length === 0) return success([]);

    const basePath = ctx.accountType === AccountType.EDUCATOR ? '/edu' : '/app';

    const grouped = new Map<string, SearchResult>();

    for (const row of rows) {
      const existing = grouped.get(row.id);
      if (existing) {
        existing.rank = Math.max(existing.rank, row.rank);
        if (row.deck_id && !existing.decks.some((d) => d.id === row.deck_id)) {
          existing.decks.push({
            id: row.deck_id,
            name: row.deck_name,
            href: `${basePath}/flashcards/${row.deck_id}/${row.id}`,
          });
        }
      } else {
        grouped.set(row.id, {
          type: 'flashcard',
          id: row.id,
          title: row.front,
          subtitle: row.back,
          rank: row.rank,
          decks: row.deck_id
            ? [
                {
                  id: row.deck_id,
                  name: row.deck_name,
                  href: `${basePath}/flashcards/${row.deck_id}/${row.id}`,
                },
              ]
            : [],
        });
      }
    }

    return success(Array.from(grouped.values()));
  }
}
export const searchService = wrapService(new SearchService(createClient), 'search.service');
