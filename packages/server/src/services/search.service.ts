import { AccountType, type RequestContext } from '@studiq/authz';
import { accessibleFilter, Permission } from '@studiq/server/lib/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { readableTopicIds } from '@studiq/server/lib/topic-access';
import { isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  DeckSearchResult,
  FlashcardSearchResult,
  SearchResult,
  SearchType,
  TopicSearchResult,
} from '@studiq/server/models/search.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

function basePathOf(ctx: RequestContext): '/edu' | '/app' {
  return ctx.accountType === AccountType.EDUCATOR ? '/edu' : '/app';
}

/** The topic RPC ranks before the `topic.read` scope applies, so it returns spare rows. */
const TOPIC_CANDIDATES = 20;

export class SearchService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /** Decks come first, then topics, then cards. Each type has its own limit. */
  async search(
    q: string,
    ctx: RequestContext,
    limit = 10,
    types: SearchType[] = ['deck', 'topic', 'flashcard'],
  ): Promise<ServiceResult<SearchResult[]>> {
    const supabase = await this.clientFactory();

    const flashcardFilter =
      types.includes('flashcard') || types.includes('deck')
        ? await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard')
        : null;
    const topicFilter = types.includes('topic')
      ? await accessibleFilter(ctx, Permission.TOPIC_READ, 'topic')
      : null;

    const [cards, decks, topics] = await Promise.all([
      types.includes('flashcard') && flashcardFilter && !isImpossibleFilter(flashcardFilter)
        ? this.searchFlashcards(supabase, q, ctx, flashcardFilter, limit)
        : null,
      types.includes('deck') && flashcardFilter && !isImpossibleFilter(flashcardFilter)
        ? this.searchDecks(supabase, q, ctx, flashcardFilter, limit)
        : null,
      types.includes('topic') && topicFilter && !isImpossibleFilter(topicFilter)
        ? this.searchTopics(supabase, q, ctx, topicFilter, limit)
        : null,
    ]);
    const rows: SearchResult[] = [];
    const answers: (ServiceResult<SearchResult[]> | null)[] = [decks, topics, cards];
    for (const answer of answers) {
      if (!answer) continue;
      if (isFailure(answer)) return answer;
      rows.push(...answer.data);
    }
    return success(rows);
  }

  private async searchDecks(
    supabase: SupabaseClient<Database>,
    q: string,
    ctx: RequestContext,
    filter: Awaited<ReturnType<typeof accessibleFilter>>,
    limit: number,
  ): Promise<ServiceResult<DeckSearchResult[]>> {
    const { data, error } = await supabase.rpc('search_decks', {
      search_query: q,
      result_limit: Math.min(limit, 3),
      p_user_id: ctx.userId,
      p_organization_id: filter.organization_id_null ? undefined : (ctx.activeOrgId ?? undefined),
    });
    if (error) return toDbFailure(error);

    return success(
      dbRows(data).map((row) => ({
        type: 'deck',
        id: row.id,
        title: row.name,
        cardCount: row.card_count,
        shared: row.shared,
        href: `${basePathOf(ctx)}/flashcards/${row.id}`,
        rank: row.rank,
      })),
    );
  }

  private async searchTopics(
    supabase: SupabaseClient<Database>,
    q: string,
    ctx: RequestContext,
    filter: Awaited<ReturnType<typeof accessibleFilter>>,
    limit: number,
  ): Promise<ServiceResult<TopicSearchResult[]>> {
    const { data, error } = await supabase.rpc('search_topics', {
      search_query: q,
      result_limit: TOPIC_CANDIDATES,
      p_organization_id: filter.organization_id,
    });
    if (error) return toDbFailure(error);

    const rows = dbRows(data);
    const readable = await readableTopicIds(
      supabase,
      rows.map((row) => row.id),
      ctx,
    );
    if (isFailure(readable)) return readable;

    return success(
      rows
        .filter((row) => readable.data.has(row.id))
        .slice(0, Math.min(limit, 3))
        .map((row) => ({
          type: 'topic',
          id: row.id,
          title: row.name,
          cardCount: row.card_count,
          href: `${basePathOf(ctx)}/topics?topic=${row.id}`,
          rank: row.rank,
        })),
    );
  }

  private async searchFlashcards(
    supabase: SupabaseClient<Database>,
    q: string,
    ctx: RequestContext,
    filter: Awaited<ReturnType<typeof accessibleFilter>>,
    limit: number,
  ): Promise<ServiceResult<FlashcardSearchResult[]>> {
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

    const basePath = basePathOf(ctx);

    const grouped = new Map<string, FlashcardSearchResult>();

    for (const row of rows) {
      const existing = grouped.get(row.id);
      if (existing) {
        existing.rank = Math.max(existing.rank, row.rank);
        if (row.deck_id && !existing.decks.some((d) => d.id === row.deck_id)) {
          existing.decks.push({
            id: row.deck_id,
            name: row.deck_name,
            href: `${basePath}/flashcards/${row.deck_id}`,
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
                  href: `${basePath}/flashcards/${row.deck_id}`,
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
