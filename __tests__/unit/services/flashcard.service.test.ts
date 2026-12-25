import { AccountType, type RequestContext } from '@studiq/authz';
import { check } from '@studiq/server/lib/authz';
import { AppError } from '@studiq/server/lib/errors';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { FlashcardService } from '@studiq/server/services/flashcard.service';
import { limitsResolver } from '@studiq/server/services/limits';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';
import { linkTable } from '#test/helpers/topic-link-table';

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

vi.mock('@studiq/server/lib/authz', () => {
  const checkMock = vi.fn().mockResolvedValue(undefined);
  return {
    check: checkMock,
    accessibleFilter: vi.fn().mockResolvedValue({}),
    can: vi.fn().mockResolvedValue(true),
    Permission: {
      FLASHCARD_READ: 'flashcard.read',
      FLASHCARD_UPDATE: 'flashcard.update',
      FLASHCARD_DELETE: 'flashcard.delete',
      TOPIC_READ: 'topic.read',
      DECK_UPDATE: 'deck.update',
    },
  };
});

vi.mock('@studiq/server/services/limits', () => ({
  limitsResolver: { checkLimit: vi.fn().mockResolvedValue(undefined) },
}));

type ChainResult = { data: unknown; count?: number; error: null };

interface FakeQueryBuilder<T> {
  select: Mock;
  eq: Mock;
  is: Mock;
  gte: Mock;
  in: Mock;
  or: Mock;
  order: Mock;
  filter: Mock;
  limit: Mock;
  single: Mock;
  maybeSingle: Mock;
  insert: Mock;
  update: Mock;
  delete: Mock;
  upsert: Mock;
  then: Promise<T>['then'];
}

function chain(result: unknown, count?: number): FakeQueryBuilder<ChainResult> {
  const resolved: ChainResult =
    count !== undefined ? { data: result, count, error: null } : { data: result, error: null };
  const promise = Promise.resolve(resolved);
  const terminal = vi.fn().mockResolvedValue(resolved);
  const c: FakeQueryBuilder<ChainResult> = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    gte: vi.fn(),
    in: vi.fn(),
    or: vi.fn(),
    order: vi.fn(),
    filter: vi.fn(),
    limit: vi.fn(),
    single: terminal,
    maybeSingle: terminal,
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    upsert: vi.fn(),
    then: promise.then.bind(promise),
  };
  for (const method of [
    c.select,
    c.eq,
    c.gte,
    c.is,
    c.in,
    c.or,
    c.order,
    c.filter,
    c.limit,
    c.insert,
    c.update,
    c.delete,
    c.upsert,
  ]) {
    method.mockImplementation(() => c);
  }
  return c;
}

/** A read the database refuses. */
function failingRead() {
  const failed = { data: null, error: { code: 'XX000', message: 'connection reset' } };
  const builder = chain(null);
  const promise = Promise.resolve(failed);
  // On the builder itself: its chain methods return it, so a copy would be left behind.
  return Object.assign(builder, { then: promise.then.bind(promise) });
}

describe('FlashcardService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  const ctx: RequestContext = {
    userId: 'test-user-id',
    accountType: AccountType.STUDENT,
    traceId: 't',
    url: '',
    method: 'GET',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };
  const service = new FlashcardService(() => Promise.resolve(mock));

  beforeEach(() => {
    vi.clearAllMocks();
    mock = mockSupabaseClient();
  });

  /** One card, the topics the caller can read, and a link table that holds `links`. */
  function routeCardLinks(links: string[], readable: string[] = []) {
    const store = linkTable('flashcard_id', links);
    mock.rpc.mockImplementation(store.rpc);
    mock.from.mockImplementation((table: string) => {
      if (table === 'flashcard_topic_assignments') return store.table();
      if (table === 'topics') return chain(readable.map((id) => ({ id })));
      const card = { id: 'fc-1', front: 'Q', back: 'A' };
      const query = chain([card]);
      query.maybeSingle = vi.fn().mockResolvedValue({ data: card, error: null });
      query.single = query.maybeSingle;
      return query;
    });
    return store;
  }

  describe('create', () => {
    it('inserts flashcard', async () => {
      const mockFlashcard = { id: 'fc-1', front: 'Q', back: 'A' };

      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValue(chain(mockFlashcard));

      const result = await service.create({ front: 'Q', back: 'A' }, ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual(mockFlashcard);
      expect(mock.from).toHaveBeenCalledWith('flashcards');
    });

    it('inserts flashcard with organization_id when activeOrgId is set', async () => {
      const mockFlashcard = { id: 'fc-1', front: 'Q', back: 'A' };
      const orgCtx = { ...ctx, activeOrgId: 'uni-1' };

      const insertChain = chain(mockFlashcard);
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValue(insertChain);

      const result = await service.create({ front: 'Q', back: 'A' }, orgCtx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual(mockFlashcard);
      expect(insertChain.insert).toHaveBeenCalledWith(
        expect.objectContaining({ organization_id: 'uni-1', created_by: ctx.userId }),
      );
    });

    it('counts only the caller content in the active org (#233)', async () => {
      const countChain = chain([], 0);
      mock.from.mockReturnValueOnce(countChain);
      mock.from.mockReturnValue(chain({ id: 'fc-1' }));

      await service.create({ front: 'Q', back: 'A' }, { ...ctx, activeOrgId: 'uni-1' });

      expect(countChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(countChain.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
    });

    it("counts only the caller's personal rows outside an org context (#1710)", async () => {
      const countChain = chain([], 0);
      mock.from.mockReturnValueOnce(countChain);
      mock.from.mockReturnValue(chain({ id: 'fc-1' }));

      await service.create({ front: 'Q', back: 'A' }, ctx);

      expect(countChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(countChain.eq).not.toHaveBeenCalledWith('organization_id', expect.anything());
      // The personal scope is the NULL branch, not an omitted filter (#1710).
      expect(countChain.is).toHaveBeenCalledWith('organization_id', null);
    });

    it('returns INTERNAL_SERVER when insert fails', async () => {
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValue({
        insert: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: null, error: { message: 'DB error' } }),
          }),
        }),
      });

      const result = await service.create({ front: 'Q', back: 'A' }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('bulkCreate', () => {
    it('counts only the caller content in the active org on the bulk path (#233)', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q1', back: 'A1' }];
      const countChain = chain([], 0);
      mock.from.mockReturnValueOnce(countChain);
      mock.rpc.mockResolvedValue({ data: flashcards, error: null });

      await service.bulkCreate(
        { cards: [{ front: 'Q1', back: 'A1' }] },
        { ...ctx, activeOrgId: 'uni-1' },
      );

      expect(countChain.eq).toHaveBeenCalledWith('created_by', ctx.userId);
      expect(countChain.eq).toHaveBeenCalledWith('organization_id', 'uni-1');
    });

    it('returns INTERNAL_SERVER when insert fails', async () => {
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.rpc.mockResolvedValue({ data: null, error: { message: 'DB error' } });

      const result = await service.bulkCreate({ cards: [{ front: 'Q1', back: 'A1' }] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });

    it('creates topic assignments when topicIds provided', async () => {
      const flashcards = [
        { id: 'fc-1', front: 'Q1', back: 'A1' },
        { id: 'fc-2', front: 'Q2', back: 'A2' },
      ];

      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }]));
      mock.rpc.mockResolvedValue({ data: flashcards, error: null });

      const result = await service.bulkCreate(
        {
          cards: [
            { front: 'Q1', back: 'A1' },
            { front: 'Q2', back: 'A2' },
          ],
          topicIds: ['t-1'],
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual(flashcards);
      expect(mock.rpc).toHaveBeenCalledWith(
        'bulk_create_flashcards',
        expect.objectContaining({ p_topic_ids: ['t-1'] }),
      );
    });

    const keyed = { idempotencyKey: 'key-1', cards: [{ front: 'Q', back: 'A' }] };

    it.each([
      ['a new key', null, 1],
      ['a key that was used', { key: 'key-1' }, 0],
    ])('checks the capacity for %s as a write needs it (#1514)', async (_label, used, checks) => {
      mock.from.mockReturnValueOnce(chain(used));
      mock.from.mockReturnValue(chain([], 0));
      mock.rpc.mockResolvedValue({ data: [], error: null });

      await service.bulkCreate(keyed, ctx);

      expect(limitsResolver.checkLimit).toHaveBeenCalledTimes(checks);
      expect(mock.rpc).toHaveBeenCalledWith(
        'bulk_create_flashcards_once',
        expect.objectContaining({ p_idempotency_key: 'key-1' }),
      );
    });

    it('looks the key up among the keys of the caller from the last 24 hours (#1514)', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T12:00:00Z') });
      const lookup = chain(null);
      mock.from.mockReturnValueOnce(lookup);
      mock.from.mockReturnValue(chain([], 0));
      mock.rpc.mockResolvedValue({ data: [], error: null });

      await service.bulkCreate(keyed, ctx);
      vi.useRealTimers();

      expect(mock.from).toHaveBeenNthCalledWith(1, 'flashcard_batch_keys');
      expect(lookup.eq.mock.calls).toEqual([
        ['user_id', 'test-user-id'],
        ['key', 'key-1'],
      ]);
      expect(lookup.gte).toHaveBeenCalledWith('created_at', '2026-12-16T12:00:00.000Z');
    });

    it('answers a key used for another batch with a conflict (#1514)', async () => {
      mock.from.mockReturnValueOnce(chain({ key: 'key-1' }));
      mock.rpc.mockResolvedValue({ data: null, error: { code: '23505', message: 'used' } });

      const result = await service.bulkCreate(keyed, ctx);

      expect(result).toEqual({ success: false, error: 'CONFLICT' });
    });
  });

  describe('list', () => {
    it('returns flashcards scoped to user', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q', back: 'A' }];

      mock.from.mockReturnValue(chain(flashcards));

      const result = await service.list(ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).items).toEqual(flashcards);
    });

    it('filters by topicIds when provided', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q', back: 'A' }];
      const listChain = chain(flashcards);

      mock.from.mockReturnValue(listChain);

      const result = await service.list(ctx, { topicIds: ['t-1'] });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).items).toEqual(flashcards);
      // The filter is what narrows the rows, and the `!inner` projection is what makes it bind.
      expect(listChain.filter).toHaveBeenCalledWith(
        'flashcard_topic_assignments.topic_id',
        'eq',
        't-1',
      );
      expect(listChain.select).toHaveBeenCalledWith(expect.stringContaining('!inner') as unknown);
    });

    it('filters by deckIds when provided', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q', back: 'A' }];
      const listChain = chain(flashcards);

      mock.from.mockReturnValue(listChain);

      const result = await service.list(ctx, { deckIds: ['d-1'] });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).items).toEqual(flashcards);
      expect(listChain.filter).toHaveBeenCalledWith('deck_id', 'eq', 'd-1');
    });

    it('filters to untagged cards with the embedded relation filter', async () => {
      const flashcards = [{ id: 'fc-1', front: 'Q', back: 'A' }];
      const listChain = chain(flashcards);

      mock.from.mockReturnValue(listChain);

      const result = await service.list(ctx, { untagged: true, deckIds: ['d-1'] });

      expect(result.success).toBe(true);
      expect(expectSuccess(result).items).toEqual(flashcards);
      expect(listChain.select).toHaveBeenCalledWith(
        expect.stringContaining('flashcard_topic_assignments(topic_id)') as unknown,
      );
      expect(listChain.select).not.toHaveBeenCalledWith(
        expect.stringContaining('!inner') as unknown,
      );
      expect(listChain.is).toHaveBeenCalledWith('flashcard_topic_assignments', null);
      expect(listChain.filter).toHaveBeenCalledWith('deck_id', 'eq', 'd-1');
    });

    it('rejects untagged combined with topicIds before querying', async () => {
      const result = await service.list(ctx, { untagged: true, topicIds: ['t-1'] });

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('UNPROCESSABLE_ENTITY');
      expect(mock.from).not.toHaveBeenCalled();
    });
  });

  describe('getById', () => {
    it('returns flashcard when found', async () => {
      const flashcard = { id: 'fc-1', front: 'Q', back: 'A' };

      mock.from.mockReturnValue(chain(flashcard));

      const result = await service.getById('fc-1', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual(flashcard);
    });

    it('returns NOT_FOUND when flashcard does not exist', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.getById('nonexistent', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('answers INTERNAL_SERVER when the card read fails (#1805)', async () => {
      // A fault must not look like an unreadable card: the detail read of a
      // card that exists answers 5xx, not 404.
      const failed = chain(null);
      failed.maybeSingle = vi
        .fn()
        .mockResolvedValue({ data: null, error: { code: '08006', message: 'connection failure' } });
      mock.from.mockReturnValue(failed);

      const result = await service.getById('fc-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });

  describe('update', () => {
    it('updates flashcard and returns it', async () => {
      const updated = { id: 'fc-1', front: 'Updated', back: 'A' };

      const updateChain = chain(updated);
      mock.from.mockReturnValueOnce(chain(updated));
      mock.from.mockReturnValueOnce(updateChain);
      mock.from.mockReturnValue(chain(updated));

      const result = await service.update('fc-1', { front: 'Updated' }, ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toBeDefined();
      expect(updateChain.update).toHaveBeenCalledWith(
        expect.objectContaining({ front: 'Updated' }),
      );
      expect(updateChain.eq).toHaveBeenCalledWith('id', 'fc-1');
    });

    it('returns NOT_FOUND when flashcard does not exist', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.update('fc-1', { front: 'Updated' }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });

    it('replaces the topic links when topicIds are given', async () => {
      const store = routeCardLinks(['fc-1:t-old'], ['t-1']);

      const result = await service.update('fc-1', { front: 'Updated', topicIds: ['t-1'] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['fc-1:t-1']);
    });

    it('updates deck_id when deckId provided', async () => {
      const updated = { id: 'fc-1', front: 'Updated', back: 'A' };

      const deckChain = chain(null);
      mock.from.mockReturnValueOnce(chain(updated));
      mock.from.mockReturnValueOnce(chain(updated));
      mock.from.mockReturnValueOnce(deckChain);
      mock.from.mockReturnValue(chain(updated));

      const result = await service.update('fc-1', { front: 'Updated', deckId: 'd-1' }, ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toBeDefined();
      expect(deckChain.update).toHaveBeenCalledWith({ deck_id: 'd-1' });
      expect(deckChain.eq).toHaveBeenCalledWith('id', 'fc-1');
    });

    it('clears topic assignments when topicIds is empty array', async () => {
      const store = routeCardLinks(['fc-1:t-1', 'fc-2:t-1']);

      const result = await service.update('fc-1', { topicIds: [] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['fc-2:t-1']);
    });

    it('updates only the topic links for a topic-only update and skips the empty card update', async () => {
      const card = { id: 'fc-1', front: 'Q', back: 'A' };
      const store = linkTable('flashcard_id', ['fc-1:t-old']);
      mock.rpc.mockImplementation(store.rpc);
      const updateChain = chain(card);
      mock.from.mockImplementation((table: string) => {
        if (table === 'flashcard_topic_assignments') return store.table();
        if (table === 'topics') return chain([{ id: 't-1' }]);
        return updateChain;
      });

      const result = await service.update('fc-1', { topicIds: ['t-1'] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['fc-1:t-1']);
      expect(updateChain.update).not.toHaveBeenCalled();
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.update', card);
    });
  });

  describe('batchMove', () => {
    const ownCard = { id: 'fc-own', created_by: ctx.userId, organization_id: 'org-1' };
    const teacherCard = { id: 'fc-teacher', created_by: 'teacher-1', organization_id: 'org-1' };
    const targetDeck = { id: 'deck-target', created_by: ctx.userId, organization_id: 'org-1' };

    it('moves every card and gates each card plus the target deck', async () => {
      mock.from.mockReturnValueOnce(chain([ownCard, teacherCard]));
      mock.from.mockReturnValueOnce(chain(targetDeck));
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.batchMove(
        {
          ids: ['fc-own', 'fc-teacher'],
          sourceDeckId: 'deck-source',
          targetDeckId: 'deck-target',
        },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual({ moved: 2 });
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.update', ownCard);
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.update', teacherCard);
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'deck.update', targetDeck);
      expect(vi.mocked(check)).not.toHaveBeenCalledWith(ctx, 'flashcard.read', teacherCard);
    });

    it('rejects the whole batch when a foreign card is not updatable, before updating', async () => {
      mock.from.mockReturnValueOnce(chain([ownCard, teacherCard]));
      vi.mocked(check)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new AppError('FORBIDDEN'));

      await expect(
        service.batchMove(
          {
            ids: ['fc-own', 'fc-teacher'],
            sourceDeckId: 'deck-source',
            targetDeckId: 'deck-target',
          },
          ctx,
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Only the card fetch happened: no deck lookup and no update statement.
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('returns NOT_FOUND when the target deck is missing', async () => {
      mock.from.mockReturnValueOnce(chain([ownCard]));
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.batchMove(
        { ids: ['fc-own'], sourceDeckId: 'deck-source', targetDeckId: 'deck-missing' },
        ctx,
      );

      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('NOT_FOUND');
      // Cards fetched + deck lookup only; no update statement.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });
  });

  describe('batchDelete', () => {
    const ownCard = { id: 'fc-own', created_by: ctx.userId, organization_id: 'org-1' };
    const otherCard = { id: 'fc-other', created_by: 'teacher-1', organization_id: 'org-1' };

    it('deletes all requested cards and gates each on flashcard.delete', async () => {
      mock.from.mockReturnValueOnce(chain([ownCard, otherCard]));
      mock.from.mockReturnValueOnce(chain(null));

      const result = await service.batchDelete({ ids: ['fc-own', 'fc-other'] }, ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual({ deleted: 2 });
      expect(vi.mocked(check)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.delete', ownCard);
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.delete', otherCard);
      expect(mock.from).toHaveBeenLastCalledWith('flashcards');
    });

    it('returns NOT_FOUND when no card matches', async () => {
      mock.from.mockReturnValueOnce(chain([]));

      const result = await service.batchDelete({ ids: ['fc-missing'] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(vi.mocked(check)).not.toHaveBeenCalled();
      // No delete statement was issued.
      expect(mock.from).toHaveBeenCalledTimes(1);
    });

    it('rejects the whole batch when a card is not deletable, before deleting', async () => {
      mock.from.mockReturnValueOnce(chain([ownCard, otherCard]));
      vi.mocked(check)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new AppError('FORBIDDEN'));

      await expect(service.batchDelete({ ids: ['fc-own', 'fc-other'] }, ctx)).rejects.toMatchObject(
        { code: 'FORBIDDEN' },
      );

      // Only the fetch happened: nothing was deleted.
      expect(mock.from).toHaveBeenCalledTimes(1);
    });
  });

  describe('delete', () => {
    it('deletes flashcard successfully', async () => {
      const existing = { id: 'fc-1', front: 'Q', back: 'A' };

      const deleteChain = chain(null);
      mock.from.mockReturnValueOnce(chain(existing));
      mock.from.mockReturnValue(deleteChain);

      const result = await service.delete('fc-1', ctx);

      expect(result.success).toBe(true);
      expect(deleteChain.delete).toHaveBeenCalled();
      expect(deleteChain.eq).toHaveBeenCalledWith('id', 'fc-1');
      expect(vi.mocked(check)).toHaveBeenCalledWith(ctx, 'flashcard.delete', existing);
    });

    it('returns NOT_FOUND when flashcard does not exist', async () => {
      mock.from.mockReturnValue(chain(null));

      const result = await service.delete('fc-1', ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
    });
  });

  describe('topic links (#1515)', () => {
    const card = { id: 'fc-1', front: 'Q', back: 'A' };

    it('copies a card with only the topics the caller can read (#1541)', async () => {
      const links = chain(null);
      mock.from.mockReturnValueOnce(chain(card));
      mock.from.mockReturnValueOnce(chain({ id: 'd-1', visibility: 'personal' }));
      mock.from.mockReturnValueOnce(chain([{ topic_id: 't-1' }, { topic_id: 't-x' }]));
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }]));
      mock.from.mockReturnValueOnce(chain({ id: 'fc-new' }));
      mock.from.mockReturnValueOnce(links);
      mock.from.mockReturnValue(chain({ id: 'fc-new' }));

      const result = await service.copy('fc-1', { targetDeckId: 'd-1' }, ctx);

      expect(result.success).toBe(true);
      expect(links.insert).toHaveBeenCalledWith([{ flashcard_id: 'fc-new', topic_id: 't-1' }]);
    });

    it('batch copies cards with only the topics the caller can read (#1541)', async () => {
      const links = chain(null);
      mock.from.mockReturnValueOnce(chain([card]));
      mock.from.mockReturnValueOnce(chain({ id: 'd-1', visibility: 'personal' }));
      mock.from.mockReturnValueOnce(
        chain([
          { flashcard_id: 'fc-1', topic_id: 't-1' },
          { flashcard_id: 'fc-1', topic_id: 't-x' },
        ]),
      );
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }]));
      mock.from.mockReturnValueOnce(chain([{ id: 'fc-new' }]));
      mock.from.mockReturnValue(links);

      const result = await service.batchCopy({ ids: ['fc-1'], targetDeckId: 'd-1' }, ctx);

      expect(result.success).toBe(true);
      expect(links.insert).toHaveBeenCalledWith([{ flashcard_id: 'fc-new', topic_id: 't-1' }]);
    });

    it.each(['copy', 'batchCopy'] as const)(
      '%s creates no card when the topic access read fails',
      async (method) => {
        const steps = [
          chain(method === 'copy' ? card : [card]),
          chain({ id: 'd-1', visibility: 'personal' }),
          chain([{ flashcard_id: 'fc-1', topic_id: 't-1' }]),
          failingRead(),
        ];
        const rest = chain([{ id: 'fc-new' }]);
        for (const step of steps) mock.from.mockReturnValueOnce(step);
        mock.from.mockReturnValue(rest);

        const result =
          method === 'copy'
            ? await service.copy('fc-1', { targetDeckId: 'd-1' }, ctx)
            : await service.batchCopy({ ids: ['fc-1'], targetDeckId: 'd-1' }, ctx);

        expect(result.success).toBe(false);
        // A retry after this error must not find a first copy already made. Every query is
        // checked: an insert before the failed read would sit on an earlier one.
        expect([...steps, rest].flatMap((query) => query.insert.mock.calls)).toEqual([]);
        expect(mock.from).toHaveBeenCalledTimes(4);
      },
    );

    it.each(['copy', 'batchCopy'] as const)(
      '%s removes its copies when the topic links cannot be written (#1991)',
      async (method) => {
        const copies = chain(method === 'copy' ? { id: 'fc-new' } : [{ id: 'fc-new' }]);
        const removed = chain(null);
        for (const step of [
          chain(method === 'copy' ? card : [card]),
          chain({ id: 'd-1', visibility: 'personal' }),
          chain([{ flashcard_id: 'fc-1', topic_id: 't-1' }]),
          chain([{ id: 't-1' }]),
          copies,
          failingRead(),
          removed,
        ]) {
          mock.from.mockReturnValueOnce(step);
        }

        const result =
          method === 'copy'
            ? await service.copy('fc-1', { targetDeckId: 'd-1' }, ctx)
            : await service.batchCopy({ ids: ['fc-1'], targetDeckId: 'd-1' }, ctx);

        expect(result).toMatchObject({ success: false, error: 'INTERNAL_SERVER' });
        expect(removed.delete).toHaveBeenCalled();
        expect(removed.in).toHaveBeenCalledWith('id', ['fc-new']);
      },
    );

    it('batchCopy creates no card when the topic link read fails (#1541)', async () => {
      const steps = [chain([card]), chain({ id: 'd-1', visibility: 'personal' }), failingRead()];
      const rest = chain([{ id: 'fc-new' }]);
      for (const step of steps) mock.from.mockReturnValueOnce(step);
      mock.from.mockReturnValue(rest);

      const result = await service.batchCopy({ ids: ['fc-1'], targetDeckId: 'd-1' }, ctx);

      // Carrying on would copy the cards without their topics and report success.
      expect(result).toMatchObject({ success: false, error: 'INTERNAL_SERVER' });
      expect([...steps, rest].flatMap((query) => query.insert.mock.calls)).toEqual([]);
      expect(mock.from).toHaveBeenCalledTimes(3);
    });

    it('refuses create with an unreadable topic and writes nothing', async () => {
      const cards = chain([], 0);
      mock.from.mockReturnValueOnce(cards);
      mock.from.mockReturnValueOnce(chain([]));
      // Anything after the lookup resolves, so the assertions below are what fail.
      mock.from.mockReturnValue(cards);

      const result = await service.create({ front: 'Q', back: 'A', topicIds: ['t-x'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(cards.insert).not.toHaveBeenCalled();
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('refuses the whole bulk create when one topic is unreadable', async () => {
      mock.from.mockReturnValueOnce(chain([], 0));
      mock.from.mockReturnValueOnce(chain([{ id: 't-1' }]));
      mock.rpc.mockResolvedValue({ data: [card], error: null });

      const result = await service.bulkCreate(
        { cards: [{ front: 'Q', back: 'A' }], topicIds: ['t-1', 't-x'] },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('refuses an update that adds an unreadable topic, before any write', async () => {
      const writes = chain(null);
      mock.from.mockReturnValueOnce(chain(card));
      mock.from.mockReturnValueOnce(chain([]));
      mock.from.mockReturnValueOnce(chain([]));
      mock.from.mockReturnValue(writes);

      const result = await service.update('fc-1', { front: 'New', topicIds: ['t-x'] }, ctx);

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      // The card, the topic lookup and the existing links: no query after them.
      expect(mock.from).toHaveBeenCalledTimes(3);
    });

    it('keeps an unreadable topic that the card already carries', async () => {
      const store = routeCardLinks(['fc-1:t-x']);

      const result = await service.update('fc-1', { topicIds: ['t-x'] }, ctx);

      expect(result.success).toBe(true);
      expect(store.pairs()).toEqual(['fc-1:t-x']);
    });

    it('refuses batch add of an unreadable topic and inserts no link', async () => {
      const writes = chain([]);
      mock.from.mockReturnValueOnce(chain([card]));
      mock.from.mockReturnValueOnce(chain([]));
      mock.from.mockReturnValueOnce(chain([]));
      mock.from.mockReturnValue(writes);

      const result = await service.batchTopics(
        { ids: ['fc-1'], operation: 'add', topicIds: ['t-x'] },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(writes.insert).not.toHaveBeenCalled();
    });

    it('lets the caller remove a topic that they cannot read', async () => {
      const removal = chain(null);
      mock.from.mockReturnValueOnce(chain([card]));
      mock.from.mockReturnValue(removal);

      const result = await service.batchTopics(
        { ids: ['fc-1'], operation: 'remove', topicIds: ['t-x'] },
        ctx,
      );

      expect(result.success).toBe(true);
      expect(removal.delete).toHaveBeenCalled();
      expect(removal.in).toHaveBeenCalledWith('topic_id', ['t-x']);
      // The card read and the delete: removing asks for no topic access.
      expect(mock.from).toHaveBeenCalledTimes(2);
    });

    it('refuses batch set when only some cards carry the topic, before the delete', async () => {
      const writes = chain(null);
      mock.from.mockReturnValueOnce(chain([card, { ...card, id: 'fc-2' }]));
      mock.from.mockReturnValueOnce(chain([]));
      mock.from.mockReturnValueOnce(chain([{ flashcard_id: 'fc-1', topic_id: 't-x' }]));
      mock.from.mockReturnValue(writes);

      const result = await service.batchTopics(
        { ids: ['fc-1', 'fc-2'], operation: 'set', topicIds: ['t-x'] },
        ctx,
      );

      expect(result).toMatchObject({ success: false, error: 'NOT_FOUND' });
      expect(writes.delete).not.toHaveBeenCalled();
      expect(writes.insert).not.toHaveBeenCalled();
    });
  });

  describe('a failed topic link write (#1541)', () => {
    const failure = { success: false, error: 'INTERNAL_SERVER' };

    it('fails the update and keeps the links the card had', async () => {
      const store = routeCardLinks(['fc-1:t-old'], ['t-1']);
      store.fail('replace');

      const result = await service.update('fc-1', { topicIds: ['t-1'] }, ctx);

      expect(result).toMatchObject(failure);
      expect(store.pairs()).toEqual(['fc-1:t-old']);
    });

    it('fails batch set when the replacement fails', async () => {
      const store = routeCardLinks(['fc-1:t-old'], ['t-1']);
      store.fail('replace');

      const result = await service.batchTopics(
        { ids: ['fc-1'], operation: 'set', topicIds: ['t-1'] },
        ctx,
      );

      expect(result).toMatchObject(failure);
    });

    it('fails batch add when the existing links cannot be read', async () => {
      const store = routeCardLinks(['fc-1:t-old'], ['t-1']);
      store.fail('read');

      const result = await service.batchTopics(
        { ids: ['fc-1'], operation: 'add', topicIds: ['t-1'] },
        ctx,
      );

      expect(result).toMatchObject(failure);
      expect(store.pairs()).toEqual(['fc-1:t-old']);
    });
  });
});
