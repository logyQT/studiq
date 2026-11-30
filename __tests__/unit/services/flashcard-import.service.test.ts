import { AccountType, type RequestContext } from '@studiq/authz';
import type { ServiceResult } from '@studiq/server/lib/service-result';
import { AppError } from '@studiq/server/lib/errors';
import { FlashcardImportService } from '@studiq/server/services/flashcard-import.service';
import { flashcardService } from '@studiq/server/services/flashcard.service';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockSupabaseClient } from '#test/helpers/supabase-mock';

vi.mock('@studiq/server/lib/authz', () => ({
  check: vi.fn().mockResolvedValue(undefined),
  Permission: { DECK_UPDATE: 'deck.update' },
}));

// The count and the plan lookup have their own tables; here only the question asked matters.
vi.mock('@studiq/server/services/flashcard.service', () => ({
  flashcardService: { checkCapacity: vi.fn() },
}));

type ChainMock = ReturnType<typeof vi.fn>;

/** A thenable PostgREST builder stand-in: every chain method returns itself. */
interface QueryBuilder {
  select: ChainMock;
  eq: ChainMock;
  single: ChainMock;
  then: ChainMock;
  catch: ChainMock;
  finally: ChainMock;
}

const CHAIN_METHODS = ['select', 'eq'] as const;

function qb(data: unknown, error: unknown = null): QueryBuilder {
  const result = { data: data ?? null, error };
  const promise = Promise.resolve(result);
  const builder: QueryBuilder = {
    select: vi.fn(),
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue(result),
    then: vi.fn(promise.then.bind(promise)),
    catch: vi.fn(promise.catch.bind(promise)),
    finally: vi.fn(promise.finally.bind(promise)),
  };
  for (const method of CHAIN_METHODS) {
    builder[method].mockReturnValue(builder);
  }
  return builder;
}

/** Narrows a service result to its data, failing the test when the call failed. */
function expectSuccess<T>(result: ServiceResult<T>): T {
  if (!result.success) throw new Error(`expected success, got ${result.error}`);
  return result.data;
}

describe('FlashcardImportService', () => {
  let mock: ReturnType<typeof mockSupabaseClient>;
  let service: FlashcardImportService;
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
    mock = mockSupabaseClient();
    service = new FlashcardImportService(() => Promise.resolve(mock));
  });

  describe('importCsv', () => {
    it('imports cards into the given deck through one RPC call', async () => {
      mock.from.mockReturnValueOnce(qb({ id: 'deck-1', name: 'Test Deck' }));
      mock.rpc.mockResolvedValue({ data: 2, error: null });

      const result = await service.importCsv(
        {
          deckId: 'deck-1',
          cards: [
            { front: 'Hello', back: 'Cześć' },
            { front: 'Thanks', back: 'Dzięki' },
          ],
        },
        ctx,
      );

      expect(expectSuccess(result)).toEqual({ imported: 2 });
      expect(mock.rpc).toHaveBeenCalledWith('import_flashcards', {
        p_cards: [
          { front: 'Hello', back: 'Cześć', topic: null, deck: null },
          { front: 'Thanks', back: 'Dzięki', topic: null, deck: null },
        ],
        p_deck_id: 'deck-1',
        p_default_deck_name: undefined,
        p_organization_id: undefined,
        p_user_id: 'user-1',
      });
    });

    it('returns NOT_FOUND for invalid deckId', async () => {
      mock.from.mockReturnValueOnce(qb(null, null));

      const result = await service.importCsv(
        { deckId: 'nonexistent', cards: [{ front: 'H', back: 'C' }] },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('NOT_FOUND');
      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('passes the card topic and deck names to the RPC', async () => {
      mock.rpc.mockResolvedValue({ data: 1, error: null });

      const result = await service.importCsv(
        { cards: [{ front: 'Hello', back: 'Cześć', topic: 'Greeting', deck: 'MyDeck' }] },
        ctx,
      );

      expect(expectSuccess(result)).toEqual({ imported: 1 });
      expect(mock.rpc).toHaveBeenCalledWith(
        'import_flashcards',
        expect.objectContaining({
          p_cards: [{ front: 'Hello', back: 'Cześć', topic: 'Greeting', deck: 'MyDeck' }],
          p_deck_id: undefined,
        }),
      );
    });

    it.each([
      ['into a new deck', undefined],
      ['into an existing deck', 'deck-1'],
    ])('writes nothing when no row is valid, %s (#888)', async (_label, deckId) => {
      const lookup = qb({ id: 'deck-1' });
      mock.from.mockReturnValue(lookup);

      const result = await service.importCsv({ deckId, cards: [] }, ctx);

      expect(expectSuccess(result)).toEqual({ imported: 0 });
      expect(mock.rpc).not.toHaveBeenCalled();
      expect(flashcardService.checkCapacity).not.toHaveBeenCalled();
    });

    it('writes nothing, not even a deck or a topic, past the plan limit (#888)', async () => {
      vi.mocked(flashcardService.checkCapacity).mockRejectedValueOnce(
        new AppError('USAGE_LIMIT_EXCEEDED'),
      );

      await expect(
        service.importCsv({ cards: [{ front: 'a', back: 'b', topic: 'New' }] }, ctx),
      ).rejects.toThrow('USAGE_LIMIT_EXCEEDED');

      expect(mock.rpc).not.toHaveBeenCalled();
    });

    it('asks the limit for every card of a long file and inserts them all (#888)', async () => {
      const cards = Array.from({ length: 120 }, (_, i) => ({ front: `q${i}`, back: `a${i}` }));
      mock.rpc.mockResolvedValue({ data: 120, error: null });

      const result = await service.importCsv({ cards }, ctx);

      expect(expectSuccess(result)).toEqual({ imported: 120 });
      expect(flashcardService.checkCapacity).toHaveBeenCalledWith(mock, ctx, 120);
      expect(mock.rpc).toHaveBeenCalledWith(
        'import_flashcards',
        expect.objectContaining({
          p_cards: cards.map((card) => ({ ...card, topic: null, deck: null })),
        }),
      );
    });

    it('maps an RPC failure to its database error code', async () => {
      mock.rpc.mockResolvedValue({
        data: null,
        error: { code: '23502', message: 'null value in column "front"' },
      });

      const result = await service.importCsv({ cards: [{ front: 'a', back: 'b' }] }, ctx);

      expect(result.success).toBe(false);
      expect(result.error).toBe('BAD_REQUEST');
    });

    it('refuses a result that does not cover every card', async () => {
      mock.rpc.mockResolvedValue({ data: 1, error: null });

      const result = await service.importCsv(
        {
          cards: [
            { front: 'a', back: 'b' },
            { front: 'c', back: 'd' },
          ],
        },
        ctx,
      );

      expect(result.success).toBe(false);
      expect(result.error).toBe('INTERNAL_SERVER');
    });
  });
});
