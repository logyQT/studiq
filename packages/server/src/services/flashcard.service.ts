import { countOwned } from '@studiq/server/lib/usage-counters';
import type { RequestContext } from '@studiq/authz';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { accessibleFilter, check, Permission } from '@studiq/server/lib/authz';
import { error as logError } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { applyAccessFilter, pageParams, pageQuery, readPage } from '@studiq/server/lib/query-list';
import type { FilterableBuilderWithExtra } from '@studiq/server/lib/postgrest';
import { isImpossibleFilter } from '@studiq/server/lib/rbac-filter';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { assertTopicsLinkable, readableTopicIds } from '@studiq/server/lib/topic-access';
import { addTopicLinks, replaceTopicLinks } from '@studiq/server/lib/topic-links';
import type {
  BatchCopyInput,
  BatchDeleteInput,
  BatchMoveInput,
  BatchTopicsInput,
  BulkCreateFlashcardsInput,
  CopyFlashcardInput,
  CreateFlashcardInput,
  FlashcardListQueryInput,
  UpdateFlashcardInput,
} from '@studiq/server/models/flashcard.model';
import { limitsResolver } from '@studiq/server/services/limits';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

const FLASHCARD_SELECT = `*, flashcard_topic_assignments(topic_id), deck_id` as const;
const FLASHCARD_SELECT_BY_TOPIC =
  `*, flashcard_topic_assignments!inner(topic_id), deck_id` as const;

/** A flashcard row with the topic assignments `list()` embeds. */
export type FlashcardListRow = Database['public']['Tables']['flashcards']['Row'] & {
  flashcard_topic_assignments: { topic_id: string }[] | null;
};

/** One page of `FlashcardService.list`. */
export interface FlashcardListPage {
  items: FlashcardListRow[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** How long `bulk_create_flashcards_once` remembers a key. */
const BATCH_KEY_LIFETIME_MS = 24 * 60 * 60 * 1000;

export class FlashcardService {
  constructor(private clientFactory: () => Promise<SupabaseClient<Database>>) {}

  /**
   * Refuses, with `USAGE_LIMIT_EXCEEDED`, to add `adding` flashcards that would take the
   * caller past the plan's `max_flashcards`. Create, bulk create and CSV import ask
   * this before they write anything.
   */
  async checkCapacity(
    supabase: SupabaseClient<Database>,
    ctx: RequestContext,
    adding = 1,
  ): Promise<void> {
    const owned = await countOwned(supabase, ctx, 'flashcards');
    await limitsResolver.checkLimit(ctx, 'max_flashcards', owned, adding);
  }

  async create(data: CreateFlashcardInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    await this.checkCapacity(supabase, ctx);

    let deckVisibility: Database['public']['Enums']['visibility_type'] | undefined;
    if (data.deckId) {
      const deck = await this.loadTargetDeck(supabase, data.deckId, ctx);
      if (isFailure(deck)) return deck;
      deckVisibility = deck.data.visibility;
    }

    const refused = await this.assertTopicsLinkable(supabase, data.topicIds ?? [], ctx);
    if (refused) return refused;

    const { data: flashcard, error } = await supabase
      .from('flashcards')
      .insert({
        front: data.front,
        back: data.back,
        created_by: ctx.userId,
        organization_id: ctx.activeOrgId,
        visibility: deckVisibility,
        deck_id: data.deckId,
        question_id: data.questionId ?? null,
      })
      .select()
      .single();

    if (error) return toDbFailure(error);

    if (data.topicIds && data.topicIds.length > 0) {
      const assignments = data.topicIds.map((topicId) => ({
        flashcard_id: flashcard.id,
        topic_id: topicId,
      }));
      await supabase.from('flashcard_topic_assignments').insert(assignments);
    }

    // deck_id is set directly on the flashcard insert above

    return success(flashcard);
  }

  async bulkCreate(
    data: BulkCreateFlashcardsInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();
    const cardCount = data.cards.length;

    // A batch that was written already needs no free capacity to be answered again.
    let sent = false;
    if (data.idempotencyKey) {
      const { data: used, error: keyError } = await supabase
        .from('flashcard_batch_keys')
        .select('key')
        .eq('user_id', ctx.userId)
        .eq('key', data.idempotencyKey)
        .gte('created_at', new Date(Date.now() - BATCH_KEY_LIFETIME_MS).toISOString())
        .maybeSingle();
      if (keyError) return toDbFailure(keyError);
      sent = used !== null;
    }
    if (!sent) await this.checkCapacity(supabase, ctx, cardCount);

    let bulkDeckVisibilities: string[] = [];
    if (data.deckId) {
      const { data: decks } = await supabase
        .from('flashcard_decks')
        .select('*')
        .eq('id', data.deckId);
      bulkDeckVisibilities = decks?.map((d) => d.visibility) ?? [];
      const deck = decks?.[0];
      if (!deck) return failure('NOT_FOUND');
      await check(ctx, Permission.DECK_UPDATE, deck);
    }

    const refused = await this.assertTopicsLinkable(supabase, data.topicIds ?? [], ctx);
    if (refused) return refused;

    const visibility = bulkDeckVisibilities.includes('group') ? 'group' : 'personal';

    const batch = {
      p_cards: data.cards.map((c) => ({ front: c.front, back: c.back })),
      p_organization_id: ctx.activeOrgId ?? undefined,
      p_visibility: visibility,
      p_deck_ids: data.deckId ? [data.deckId] : [],
      p_topic_ids: data.topicIds ?? [],
    };
    const { data: flashcards, error } = data.idempotencyKey
      ? await supabase.rpc('bulk_create_flashcards_once', {
          p_idempotency_key: data.idempotencyKey,
          ...batch,
        })
      : await supabase.rpc('bulk_create_flashcards', { p_user_id: ctx.userId, ...batch });

    if (error) return toDbFailure(error);

    return success(flashcards);
  }

  async list(
    ctx: RequestContext,
    filters?: Partial<FlashcardListQueryInput>,
  ): Promise<ServiceResult<FlashcardListPage>> {
    const supabase = await this.clientFactory();
    const paging = pageParams(filters, { sortBy: 'created_at', limit: 50 });

    const hasDeckFilter = !!(filters?.deckIds && filters.deckIds.length > 0);
    const hasTopicFilter = !!(filters?.topicIds && filters.topicIds.length > 0);
    const hasSearch = !!filters?.q;
    const hasUntaggedFilter = filters?.untagged === true;

    if (hasUntaggedFilter && hasTopicFilter) return failure('UNPROCESSABLE_ENTITY');

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success({ items: [], nextCursor: null, hasMore: false });

    // Both projections are literal constants: PostgREST only infers the row type
    // from a literal, and `!inner` is required for the topic filter to narrow rows.
    const applyFilters = <T extends FilterableBuilderWithExtra<T>>(q: T): T => {
      let query = applyAccessFilter(q, filter);

      if (hasTopicFilter) {
        if (filters.topicIds!.length === 1) {
          query = query.filter('flashcard_topic_assignments.topic_id', 'eq', filters.topicIds![0]!);
        } else {
          query = query.filter(
            'flashcard_topic_assignments.topic_id',
            'in',
            `(${filters.topicIds!.join(',')})`,
          );
        }
      }

      if (hasDeckFilter) {
        if (filters.deckIds!.length === 1) {
          query = query.filter('deck_id', 'eq', filters.deckIds![0]!);
        } else {
          query = query.filter('deck_id', 'in', `(${filters.deckIds!.join(',')})`);
        }
      }

      if (hasUntaggedFilter) {
        // A top-level filter on the embedded relation keeps the anti-join in SQL,
        // so cursor paging still walks only matching rows instead of scanning pages
        // in memory. The projection includes the embed for the filter to bind.
        query = query.is('flashcard_topic_assignments', null);
      }

      if (hasSearch) {
        const searchTerm = `%${filters.q}%`;
        query = query.or(`front.ilike.${searchTerm},back.ilike.${searchTerm}`);
      }
      return query;
    };

    let query = applyFilters(
      supabase
        .from('flashcards')
        .select(hasTopicFilter ? FLASHCARD_SELECT_BY_TOPIC : FLASHCARD_SELECT),
    );

    query = pageQuery(query, paging);

    return readPage(query, { ...paging, map: (row) => row });
  }

  async listByDeck(deckIds: string[], ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success([]);

    let query = applyAccessFilter(
      supabase.from('flashcards').select('*, flashcard_topic_assignments(topic_id), deck_id'),
      filter,
    );

    if (deckIds.length > 0) {
      if (deckIds.length === 1) {
        query = query.filter('deck_id', 'eq', deckIds[0]);
      } else {
        query = query.filter('deck_id', 'in', `(${deckIds.join(',')})`);
      }
    }

    const { data, error } = await query;
    if (error) return toDbFailure(error);
    return success(dbRows(data));
  }

  async getById(id: string, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const card = await this.loadVisible(id, ctx);
    if (isFailure(card)) return card;
    return card.data ? success(card.data) : failure('NOT_FOUND');
  }

  async update(
    id: string,
    data: UpdateFlashcardInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    // Suspension is a per-user preference (suspended_cards), so a suspend-only body
    // only needs read access. Anything that edits the card itself — including a mixed
    // body and a no-op PUT — keeps the card.update gate, so a reader can never borrow
    // this path to mutate content. Mirrors `flashcard-deck.service.update`.
    const touchesCardContent =
      data.front !== undefined ||
      data.back !== undefined ||
      data.visibility !== undefined ||
      data.topicIds !== undefined ||
      data.deckId !== undefined;

    const denied = await this.assertCardWritable(
      supabase,
      id,
      ctx,
      touchesCardContent || data.suspended === undefined
        ? Permission.FLASHCARD_UPDATE
        : Permission.FLASHCARD_READ,
    );
    if (denied) return denied;

    const refused = await this.assertTopicsLinkable(supabase, data.topicIds ?? [], ctx, [id]);
    if (refused) return refused;

    if (touchesCardContent) {
      const updateFields: Database['public']['Tables']['flashcards']['Update'] = {};
      if (data.front !== undefined) updateFields.front = data.front;
      if (data.back !== undefined) updateFields.back = data.back;

      // A topic-only or deck-only body is not an empty card update: skip the
      // statement so it cannot answer NOT_FOUND from a no-column UPDATE.
      if (Object.keys(updateFields).length > 0) {
        const { data: flashcard, error } = await supabase
          .from('flashcards')
          .update(updateFields)
          .eq('id', id)
          .select()
          .single();

        if (error && error.code !== 'PGRST116') return toDbFailure(error);
        if (!flashcard) return failure('NOT_FOUND');
      }
    }

    if (data.topicIds !== undefined) {
      const updateLinksFailed = await replaceTopicLinks(
        supabase,
        'flashcard_topic_assignments',
        [id],
        data.topicIds,
      );
      if (updateLinksFailed) return updateLinksFailed;
    }

    if (data.deckId !== undefined) {
      const { error: dError } = await supabase
        .from('flashcards')
        .update({ deck_id: data.deckId ?? null })
        .eq('id', id);
      if (dError) return toDbFailure(dError);
    }

    if (data.suspended === true) {
      const { error } = await supabase
        .from('suspended_cards')
        .upsert(
          { user_id: ctx.userId, flashcard_id: id, reason: 'manual' },
          { onConflict: 'user_id, flashcard_id', ignoreDuplicates: true },
        );
      if (error) return toDbFailure(error);
    } else if (data.suspended === false) {
      const { error: unsuspendError } = await supabase
        .from('suspended_cards')
        .delete()
        .eq('user_id', ctx.userId)
        .eq('flashcard_id', id);
      if (unsuspendError) return toDbFailure(unsuspendError);

      // Restore is the only early exit from a rest, and it also restores a resting
      // (not suspended) card: full reset of the ladder for this caller (#1063).
      const { error: resetError } = await supabase
        .from('flashcard_review_state')
        .update({
          sm2_lapse_count: 0,
          leech_stage: 0,
          is_leech: false,
          leech_rest_until: null,
        })
        .eq('user_id', ctx.userId)
        .eq('flashcard_id', id);
      if (resetError) return toDbFailure(resetError);
    }

    const { data: updatedFlashcard } = await supabase
      .from('flashcards')
      .select('*, flashcard_topic_assignments(topic_id), deck_id')
      .eq('id', id)
      .single();

    if (!updatedFlashcard) return failure('NOT_FOUND');
    return success(updatedFlashcard);
  }

  async delete(id: string, ctx: RequestContext): Promise<ServiceResult<void>> {
    const supabase = await this.clientFactory();

    const denied = await this.assertCardWritable(supabase, id, ctx, Permission.FLASHCARD_DELETE);
    if (denied) return denied;

    const { error } = await supabase.from('flashcards').delete().eq('id', id);

    if (error) return toDbFailure(error);

    return success(undefined);
  }

  async copy(
    id: string,
    data: CopyFlashcardInput,
    ctx: RequestContext,
  ): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const { data: original, error: fetchError } = await supabase
      .from('flashcards')
      .select()
      .eq('id', id)
      .maybeSingle();

    if (fetchError || !original) return failure('NOT_FOUND');
    await check(ctx, Permission.FLASHCARD_READ, original);

    const deck = await this.loadTargetDeck(supabase, data.targetDeckId, ctx);
    if (isFailure(deck)) return deck;

    // Every read that can fail the copy comes before the insert: an error after it would
    // leave a card behind, and a retry would make a second one.
    const { data: topicAssignments, error: topicFetchError } = await supabase
      .from('flashcard_topic_assignments')
      .select('topic_id')
      .eq('flashcard_id', id);

    if (topicFetchError) return toDbFailure(topicFetchError);

    // The copy takes only the topics the caller can read (#1541). It does not refuse: the
    // caller asked for the card, not for a particular topic.
    const sourceTopicIds = dbRows(topicAssignments).map((a) => a.topic_id);
    const readable = await readableTopicIds(supabase, sourceTopicIds, ctx);
    if (isFailure(readable)) return readable;

    const { data: newFlashcard, error: insertError } = await supabase
      .from('flashcards')
      .insert({
        front: original.front,
        back: original.back,
        created_by: ctx.userId,
        organization_id: ctx.activeOrgId,
        visibility: deck.data.visibility,
        deck_id: data.targetDeckId,
      })
      .select()
      .single();

    if (insertError) return toDbFailure(insertError);

    const newTopicAssignments = sourceTopicIds
      .filter((topicId) => readable.data.has(topicId))
      .map((topicId) => ({ flashcard_id: newFlashcard.id, topic_id: topicId }));
    const linkFailed = await this.linkCopies(supabase, [newFlashcard.id], newTopicAssignments);
    if (linkFailed) return linkFailed;

    const { data: resultFlashcard } = await supabase
      .from('flashcards')
      .select('*, flashcard_topic_assignments(topic_id), deck_id')
      .eq('id', newFlashcard.id)
      .single();

    if (!resultFlashcard) return failure('NOT_FOUND');
    return success(resultFlashcard);
  }

  /**
   * The topic links of fresh copies. A copy is all-or-nothing (#1991): when the links
   * cannot be written, the copies go too, so a retry does not add a second set.
   */
  private async linkCopies(
    supabase: SupabaseClient<Database>,
    copyIds: string[],
    links: Array<{ flashcard_id: string; topic_id: string }>,
  ): Promise<ServiceResult<never> | null> {
    if (links.length === 0) return null;
    const { error } = await supabase.from('flashcard_topic_assignments').insert(links);
    if (!error) return null;
    await supabase.from('flashcards').delete().in('id', copyIds);
    return toDbFailure(error);
  }

  async batchDelete(data: BatchDeleteInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const loaded = await this.loadBatchFor(supabase, data.ids, ctx, Permission.FLASHCARD_DELETE);
    if (isFailure(loaded)) return loaded;

    const { error } = await supabase.from('flashcards').delete().in('id', data.ids);

    if (error) return toDbFailure(error);

    return success({ deleted: data.ids.length });
  }

  async batchTopics(data: BatchTopicsInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const op = data.operation;
    const topicIds = data.topicIds ?? [];

    const loaded = await this.loadBatchFor(supabase, data.ids, ctx, Permission.FLASHCARD_UPDATE);
    if (isFailure(loaded)) return loaded;

    // Before any write. `remove` links nothing.
    if (op !== 'remove') {
      const refused = await this.assertTopicsLinkable(supabase, topicIds, ctx, data.ids);
      if (refused) return refused;
    }

    if (op === 'add') {
      const addFailed = await addTopicLinks(
        supabase,
        'flashcard_topic_assignments',
        data.ids,
        topicIds,
      );
      if (addFailed) return addFailed;
    } else if (op === 'remove' && topicIds.length > 0) {
      const { error } = await supabase
        .from('flashcard_topic_assignments')
        .delete()
        .in('flashcard_id', data.ids)
        .in('topic_id', topicIds);

      if (error) return toDbFailure(error);
    } else if (op === 'set') {
      const setFailed = await replaceTopicLinks(
        supabase,
        'flashcard_topic_assignments',
        data.ids,
        topicIds,
      );
      if (setFailed) return setFailed;
    }

    return success({ updated: data.ids.length });
  }

  async batchMove(data: BatchMoveInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const loaded = await this.loadBatchFor(supabase, data.ids, ctx, Permission.FLASHCARD_UPDATE);
    if (isFailure(loaded)) return loaded;

    const deck = await this.loadTargetDeck(supabase, data.targetDeckId, ctx);
    if (isFailure(deck)) return deck;

    const { error: updateError } = await supabase
      .from('flashcards')
      .update({ deck_id: data.targetDeckId })
      .in('id', data.ids);
    if (updateError) return toDbFailure(updateError);

    return success({ moved: data.ids.length });
  }

  async batchCopy(data: BatchCopyInput, ctx: RequestContext): Promise<ServiceResult<unknown>> {
    const supabase = await this.clientFactory();

    const loaded = await this.loadBatchFor(supabase, data.ids, ctx, Permission.FLASHCARD_READ);
    if (isFailure(loaded)) return loaded;
    const originalRows = loaded.data;

    const deck = await this.loadTargetDeck(supabase, data.targetDeckId, ctx);
    if (isFailure(deck)) return deck;

    // Read before the insert, for the same reason as in `copy`.
    const { data: topicAssignments, error: topicFetchError } = await supabase
      .from('flashcard_topic_assignments')
      .select('flashcard_id, topic_id')
      .in('flashcard_id', data.ids);

    if (topicFetchError) return toDbFailure(topicFetchError);

    const readable = await readableTopicIds(
      supabase,
      [...new Set(dbRows(topicAssignments).map((a) => a.topic_id))],
      ctx,
    );
    if (isFailure(readable)) return readable;

    const cardsToInsert = originalRows.map((fc) => ({
      front: fc.front,
      back: fc.back,
      created_by: ctx.userId,
      organization_id: ctx.activeOrgId,
      visibility: deck.data.visibility,
      deck_id: data.targetDeckId,
    }));

    const { data: newFlashcards, error: insertError } = await supabase
      .from('flashcards')
      .insert(cardsToInsert)
      .select();

    if (insertError) return toDbFailure(insertError);
    const inserted = dbRows(newFlashcards);
    if (inserted.length === 0) return failure('NOT_FOUND');

    if (dbRows(topicAssignments).length > 0) {
      const oldToNew = new Map(
        originalRows.flatMap((fc, i) => {
          const copy = inserted[i];
          return copy ? [[fc.id, copy.id] as const] : [];
        }),
      );
      const newAssignments = dbRows(topicAssignments)
        .filter((a) => readable.data.has(a.topic_id))
        .map((a) => ({
          flashcard_id: oldToNew.get(a.flashcard_id),
          topic_id: a.topic_id,
        }))
        .filter((a): a is { flashcard_id: string; topic_id: string } => !!a.flashcard_id);

      const linkFailed = await this.linkCopies(
        supabase,
        inserted.map((copy) => copy.id),
        newAssignments,
      );
      if (linkFailed) return linkFailed;
    }

    // deck_id is already set on each new flashcard in the insert above

    return success({ copied: data.ids.length, flashcards: inserted });
  }

  /**
   * One readable card in the list projection. The RBAC scope decides
   * visibility, so a card the caller may not read is indistinguishable from a
   * missing one. This is the readability predicate every per-card practice read
   * and write shares (#1785): the practice service asks this instead of
   * repeating the query.
   *
   * A failed read is not visibility: it answers `INTERNAL_SERVER`, because the
   * batch client re-queues a 5xx and drops a 404, and a dropped rating is lost
   * (#1805).
   */
  async loadVisible(
    id: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<FlashcardListRow | null>> {
    const supabase = await this.clientFactory();

    const filter = await accessibleFilter(ctx, Permission.FLASHCARD_READ, 'flashcard');
    if (isImpossibleFilter(filter)) return success(null);

    const { data, error: readError } = await applyAccessFilter(
      supabase.from('flashcards').select(FLASHCARD_SELECT).eq('id', id),
      filter,
    ).maybeSingle();

    if (readError) {
      logError('flashcard visibility read failed', {
        flashcardId: id,
        dbErrorCode: readError.code,
        dbErrorMessage: readError.message,
      });
      return failure('INTERNAL_SERVER');
    }

    return success(data);
  }

  /**
   * Guards a single-row write: the card has to exist and the caller has to hold
   * `permission` on it. A missing id answers `NOT_FOUND` (never `FORBIDDEN`),
   * so the response does not confirm that an unreadable card exists.
   */
  private async assertCardWritable(
    supabase: SupabaseClient<Database>,
    id: string,
    ctx: RequestContext,
    permission: string,
  ): Promise<ServiceResult<never> | null> {
    const { data: existing, error } = await supabase
      .from('flashcards')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error || !existing) return failure('NOT_FOUND');
    await check(ctx, permission, existing);
    return null;
  }

  /**
   * Loads every requested card and enforces one permission on each: a batch
   * write either applies to all of them or to none. A batch whose cards are all
   * missing or unreadable is `NOT_FOUND`, not a silent no-op.
   */
  private async loadBatchFor(
    supabase: SupabaseClient<Database>,
    ids: string[],
    ctx: RequestContext,
    permission: string,
  ): Promise<ServiceResult<Database['public']['Tables']['flashcards']['Row'][]>> {
    const { data: flashcards, error } = await supabase.from('flashcards').select('*').in('id', ids);

    if (error) return toDbFailure(error);
    const cards = dbRows(flashcards);
    if (cards.length === 0) return failure('NOT_FOUND');

    for (const card of cards) {
      await check(ctx, permission, card);
    }
    return success(cards);
  }

  /** The flashcard side of `assertTopicsLinkable`: `cardIds` keep the topics they have. */
  private assertTopicsLinkable(
    supabase: SupabaseClient<Database>,
    topicIds: string[],
    ctx: RequestContext,
    cardIds: string[] = [],
  ): Promise<ServiceResult<never> | null> {
    return assertTopicsLinkable(supabase, topicIds, ctx, {
      itemIds: cardIds,
      readLinks: async (unreadable) => {
        const { data, error } = await supabase
          .from('flashcard_topic_assignments')
          .select('flashcard_id, topic_id')
          .in('flashcard_id', cardIds)
          .in('topic_id', unreadable);
        if (error) return toDbFailure(error);
        return success(
          dbRows(data).map((link) => ({ itemId: link.flashcard_id, topicId: link.topic_id })),
        );
      },
    });
  }

  /**
   * The deck a card is being moved or copied into. That lands the card in the
   * deck's scope, so it takes `deck.update`, not merely read access.
   */
  private async loadTargetDeck(
    supabase: SupabaseClient<Database>,
    deckId: string,
    ctx: RequestContext,
  ): Promise<ServiceResult<Database['public']['Tables']['flashcard_decks']['Row']>> {
    const { data: deck, error } = await supabase
      .from('flashcard_decks')
      .select('*')
      .eq('id', deckId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!deck) return failure('NOT_FOUND');
    await check(ctx, Permission.DECK_UPDATE, deck);
    return success(deck);
  }
}
export const flashcardService = wrapService(
  new FlashcardService(createClient),
  'flashcard.service',
);
