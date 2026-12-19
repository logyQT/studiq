import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { SearchService } from '@studiq/server/services/search.service';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({ or: 'created_by.eq.user-1' }),
  Permission: { FLASHCARD_READ: 'flashcard.read', TOPIC_READ: 'topic.read' },
}));

const readable = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock('@studiq/server/lib/topic-access', () => ({
  readableTopicIds: vi.fn(() => Promise.resolve({ success: true, data: readable.ids })),
}));

/** A row of `search_topics`. */
const topic = (id: string) => ({ id, name: `Bones ${id}`, card_count: 2, rank: 0.5 });

type QueryResult = { data: unknown; error: unknown };
type QueryChain = {
  rpc: Mock<(...args: unknown[]) => QueryChain>;
  then: Promise<QueryResult>['then'];
  catch: Promise<QueryResult>['catch'];
  finally: Promise<QueryResult>['finally'];
};

function qb(data: unknown, error: unknown = null) {
  const promise = Promise.resolve<QueryResult>({ data: data ?? null, error });
  const b: QueryChain = {
    rpc: vi.fn(() => b),
    then: promise.then.bind(promise),
    catch: promise.catch.bind(promise),
    finally: promise.finally.bind(promise),
  };
  return b;
}

describe('SearchService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: SearchService;
  const ctx: RequestContext = {
    userId: 'user-1',
    accountType: AccountType.STUDENT,
    traceId: 'test',
    url: '',
    method: 'POST',
    activeOrgId: null,
    orgRoleId: null,
    groupIds: [],
    permissionScopes: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    readable.ids = new Set();
    mock = mockSupabaseClient();
    mock.rpc.mockImplementation(() => qb([]));
    service = new SearchService(() => Promise.resolve(mock));
  });

  describe('search', () => {
    it('returns empty when filter is impossible', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ _impossible: true });

      const result = await service.search('test', ctx);
      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual([]);
    });

    it('asks the RPC for the personal scope and keeps its personal row', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({
        created_by: 'user-1',
        organization_id_null: true,
      });
      mock.rpc.mockReturnValueOnce(
        qb([
          {
            id: 'fc-personal',
            front: 'Hello',
            back: 'Cześć',
            rank: 0.9,
            deck_id: 'd-1',
            deck_name: 'Deck',
          },
        ]),
      );

      const result = await service.search('test', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result).map((row) => row.id)).toEqual(['fc-personal']);
      expect(mock.rpc).toHaveBeenCalledWith('search_flashcards', {
        search_query: 'test',
        result_limit: 10,
        p_user_id: 'user-1',
        p_personal_only: true,
        p_organization_id: undefined,
      });
    });

    it('sends an active org as the RPC organization parameter', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({
        created_by: 'user-1',
        organization_id: 'org-1',
      });
      mock.rpc.mockReturnValueOnce(qb([]));

      await service.search('test', ctx);

      expect(mock.rpc).toHaveBeenCalledWith('search_flashcards', {
        search_query: 'test',
        result_limit: 10,
        p_user_id: 'user-1',
        p_personal_only: false,
        p_organization_id: 'org-1',
      });
    });

    it('returns search results', async () => {
      const rows = [
        { id: 'fc-1', front: 'Hello', back: 'Cześć', rank: 0.9, deck_id: 'd-1', deck_name: 'Deck' },
      ];
      mock.rpc.mockReturnValueOnce(qb(rows));

      const result = await service.search('hello', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toHaveLength(1);
      expect(expectSuccess(result)[0]?.title).toBe('Hello');
    });

    it('groups results by flashcard id', async () => {
      const rows = [
        {
          id: 'fc-1',
          front: 'Hello',
          back: 'Cześć',
          rank: 0.8,
          deck_id: 'd-1',
          deck_name: 'Deck1',
        },
        {
          id: 'fc-1',
          front: 'Hello',
          back: 'Cześć',
          rank: 0.9,
          deck_id: 'd-2',
          deck_name: 'Deck2',
        },
      ];
      mock.rpc.mockReturnValueOnce(qb(rows));

      const result = await service.search('hello', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toHaveLength(1);
      expect(expectSuccess(result)[0]).toMatchObject({
        decks: [{ id: 'd-1' }, { id: 'd-2' }],
        rank: 0.9, // max rank
      });
    });

    it('puts decks, then topics, then cards, each with its own limit', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ organization_id: 'org-1' });
      mock.rpc.mockReturnValueOnce(
        qb([
          { id: 'fc-1', front: 'Bone', back: 'Kość', rank: 0.9, deck_id: 'd-1', deck_name: 'A' },
        ]),
      );
      mock.rpc.mockReturnValueOnce(
        qb([{ id: 'd-2', name: 'Bones', shared: true, card_count: 4, rank: 0.1 }]),
      );
      mock.rpc.mockReturnValueOnce(qb(['t-1', 't-2', 't-3', 't-4'].map(topic)));
      readable.ids = new Set(['t-1', 't-2', 't-3', 't-4']);

      const result = await service.search('bone', { ...ctx, activeOrgId: 'org-1' }, 10);

      expect(expectSuccess(result).map((row) => row.type)).toEqual([
        'deck',
        'topic',
        'topic',
        'topic',
        'flashcard',
      ]);
      expect(mock.rpc).toHaveBeenCalledWith('search_decks', {
        search_query: 'bone',
        result_limit: 3,
        p_user_id: 'user-1',
        p_organization_id: 'org-1',
      });
    });

    it('lists only the topics that `topic.read` reaches, and links each to its cards', async () => {
      mock.rpc.mockReturnValueOnce(qb(['hidden', 't-1'].map(topic)));
      readable.ids = new Set(['t-1']);
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ organization_id: 'org-1' });

      const result = await service.search(
        'bone',
        { ...ctx, accountType: AccountType.EDUCATOR, activeOrgId: 'org-1' },
        10,
        ['topic'],
      );

      expect(expectSuccess(result)).toEqual([
        {
          type: 'topic',
          id: 't-1',
          title: 'Bones t-1',
          cardCount: 2,
          href: '/edu/topics?topic=t-1',
          rank: 0.5,
        },
      ]);
      expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('search_topics', {
        search_query: 'bone',
        result_limit: 20,
        p_organization_id: 'org-1',
      });
    });

    it('keeps a smaller limit for the topics', async () => {
      mock.rpc.mockReturnValueOnce(qb(['t-1', 't-2'].map(topic)));
      readable.ids = new Set(['t-1', 't-2']);

      const result = await service.search('bone', ctx, 1, ['topic']);

      expect(expectSuccess(result)).toHaveLength(1);
    });

    it('returns the error of the topic search', async () => {
      mock.rpc.mockReturnValueOnce(qb(null, { message: 'RPC error' }));

      const result = await service.search('bone', ctx, 10, ['topic']);

      expect(result.success).toBe(false);
    });

    it('lets topic.read without flashcard.read read topics', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ organization_id: 'org-1' });
      mock.rpc.mockReturnValueOnce(qb(['t-1'].map(topic)));
      readable.ids = new Set(['t-1']);

      const result = await service.search('bone', { ...ctx, activeOrgId: 'org-1' }, 10, ['topic']);

      expect(expectSuccess(result).map((row) => row.id)).toEqual(['t-1']);
      expect(accessibleFilter).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ activeOrgId: 'org-1' }),
        'topic.read',
        'topic',
      );
    });

    it('does not call the topic RPC when topic.read is impossible', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter).mockResolvedValueOnce({ _impossible: true });

      const result = await service.search('bone', ctx, 10, ['topic']);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual([]);
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('keeps topic results when the flashcard filter is impossible', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter)
        .mockResolvedValueOnce({ _impossible: true })
        .mockResolvedValueOnce({ organization_id: 'org-1' });
      mock.rpc.mockReturnValueOnce(qb(['t-1'].map(topic)));
      readable.ids = new Set(['t-1']);

      const result = await service.search('bone', { ...ctx, activeOrgId: 'org-1' });

      expect(expectSuccess(result).map((row) => row.id)).toEqual(['t-1']);
      expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('search_topics', {
        search_query: 'bone',
        result_limit: 20,
        p_organization_id: 'org-1',
      });
    });

    it('gives the topic RPC the topic.read scope, not the flashcard scope', async () => {
      const { accessibleFilter } = await import('@studiq/server/lib/authz');
      vi.mocked(accessibleFilter)
        .mockResolvedValueOnce({ organization_id: 'org-cards' })
        .mockResolvedValueOnce({ created_by: 'user-1', organization_id_null: true });
      mock.rpc.mockReturnValueOnce(qb([]));
      mock.rpc.mockReturnValueOnce(qb(['t-1'].map(topic)));
      readable.ids = new Set(['t-1']);

      const result = await service.search('bone', { ...ctx, activeOrgId: 'org-1' }, 10, [
        'flashcard',
        'topic',
      ]);

      expect(expectSuccess(result).map((row) => row.id)).toEqual(['t-1']);
      expect(mock.rpc).toHaveBeenCalledWith('search_topics', {
        search_query: 'bone',
        result_limit: 20,
        p_organization_id: undefined,
      });
    });

    it('asks only for the requested type', async () => {
      mock.rpc.mockReturnValueOnce(qb([]));

      await service.search('bone', ctx, 10, ['deck']);

      expect(mock.rpc).toHaveBeenCalledTimes(1);
      expect(mock.rpc).toHaveBeenCalledWith('search_decks', expect.anything());
    });

    it('returns empty when no results', async () => {
      mock.rpc.mockReturnValueOnce(qb([]));

      const result = await service.search('xyz', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual([]);
    });

    it('returns error on RPC failure', async () => {
      mock.rpc.mockReturnValueOnce(qb(null, { message: 'RPC error' }));

      const result = await service.search('test', ctx);

      expect(result.success).toBe(false);
    });

    it('returns empty when data is null', async () => {
      mock.rpc.mockReturnValueOnce(qb(null, null));

      const result = await service.search('test', ctx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)).toEqual([]);
    });

    it('uses /edu path for educators', async () => {
      const educatorCtx = { ...ctx, accountType: AccountType.EDUCATOR };
      const rows = [
        { id: 'fc-1', front: 'Hello', back: 'Cześć', rank: 0.9, deck_id: 'd-1', deck_name: 'Deck' },
      ];
      mock.rpc.mockReturnValueOnce(qb(rows));

      const result = await service.search('hello', educatorCtx);

      expect(result.success).toBe(true);
      expect(expectSuccess(result)[0]).toMatchObject({
        decks: [{ href: '/edu/flashcards/d-1' }],
      });
    });
  });
});
