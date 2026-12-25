import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AccountType, type RequestContext } from '@studiq/authz';
import { systemPrompt } from '@studiq/server/agents/system';
import { addFlashcardsTool } from '@studiq/server/agents/tools/write/add-flashcards.tool';
import { createDeckTool } from '@studiq/server/agents/tools/write/create-deck.tool';
import { deleteDeckTool } from '@studiq/server/agents/tools/write/delete-deck.tool';
import { deleteFlashcardsTool } from '@studiq/server/agents/tools/write/delete-flashcards.tool';
import { moveFlashcardsTool } from '@studiq/server/agents/tools/write/move-flashcards.tool';
import { updateDeckTool } from '@studiq/server/agents/tools/write/update-deck.tool';
import { updateFlashcardTool } from '@studiq/server/agents/tools/write/update-flashcard.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { AppError } from '@studiq/server/lib/errors';
import { isRecord } from '@studiq/server/lib/record';
import { asSchema, type ToolExecutionOptions } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type DeckWriteBody = {
  name?: string;
  description?: string;
  visibility?: string;
  groupIds?: string[];
};
type BulkCreateBody = { deckId: string; cards: unknown[]; idempotencyKey: string };

const mocks = vi.hoisted(() => ({
  deckCreate: vi.fn<(body: DeckWriteBody, ctx: RequestContext) => Promise<unknown>>(),
  deckUpdate: vi.fn(),
  deckDelete: vi.fn(),
  flashcardBulkCreate: vi.fn<(body: BulkCreateBody, ctx: RequestContext) => Promise<unknown>>(),
  flashcardUpdate: vi.fn(),
  flashcardBatchMove: vi.fn(),
  flashcardBatchDelete: vi.fn(),
  enqueueTrace: vi.fn(),
}));

vi.mock('@studiq/server/controllers/flashcard-deck.controller', () => ({
  flashcardDeckController: {
    create: mocks.deckCreate,
    update: mocks.deckUpdate,
    delete: mocks.deckDelete,
  },
}));
vi.mock('@studiq/server/controllers/flashcard.controller', () => ({
  flashcardController: {
    bulkCreate: mocks.flashcardBulkCreate,
    update: mocks.flashcardUpdate,
    batchMove: mocks.flashcardBatchMove,
    batchDelete: mocks.flashcardBatchDelete,
  },
}));
vi.mock('@studiq/server/lib/trace-queue', () => ({
  enqueueTrace: mocks.enqueueTrace,
}));

const options: ToolExecutionOptions<Record<string, unknown>> = {
  toolCallId: 'call-1',
  messages: [],
  context: {},
};

const contextA: RequestContext = {
  traceId: 'trace-a',
  userId: 'user-a',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: 'org-a',
  url: '',
  method: 'POST',
  groupIds: [],
  groupRoles: {},
  permissionScopes: {},
};

const contextB: RequestContext = {
  ...contextA,
  traceId: 'trace-b',
  userId: 'user-b',
  activeOrgId: 'org-b',
  accountType: AccountType.MANAGER,
};

function ok(data: unknown) {
  return { success: true, statusCode: 200, data };
}

function failure(error: string, statusCode = 404) {
  return { success: false, statusCode, error };
}

async function withContext<T>(context: RequestContext, run: () => Promise<T>): Promise<T> {
  return conversationStorage.run({ conversationId: 'conv-1', requestContext: context }, run);
}

function isErrorResult(result: unknown, error: string): boolean {
  return isRecord(result) && result.type === 'error' && result.error === error;
}

/** Runs a tool input through its schema the way the SDK does before execute. */
async function acceptsToolInput(
  schema: Parameters<typeof asSchema>[0],
  value: unknown,
): Promise<boolean> {
  const validate = asSchema(schema).validate;
  if (!validate) throw new Error('the tool input schema has no validate function');
  return (await validate(value)).success;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DECK_ID = '00000000-0000-4000-8000-000000000001';
const CARD_ID = '00000000-0000-4000-8000-000000000002';

const deckRow = {
  id: 'deck-1',
  name: 'Biology',
  description: 'Cells and plants',
  flashcard_count: 4,
  visibility: 'personal',
};

function cards(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    front: `Front ${index}`,
    back: `Back ${index}`,
  }));
}

function cardIds(count: number) {
  return Array.from(
    { length: count },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
}

const allTools = [
  createDeckTool,
  updateDeckTool,
  deleteDeckTool,
  addFlashcardsTool,
  updateFlashcardTool,
  moveFlashcardsTool,
  deleteFlashcardsTool,
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deckCreate.mockResolvedValue(ok(deckRow));
  mocks.deckUpdate.mockResolvedValue(ok(deckRow));
  mocks.deckDelete.mockResolvedValue(ok({ success: true }));
  mocks.flashcardBulkCreate.mockResolvedValue(ok([{ id: 'card-1' }, { id: 'card-2' }]));
  mocks.flashcardUpdate.mockResolvedValue(
    ok({ id: 'card-1', front: 'New front', back: 'Old back' }),
  );
  mocks.flashcardBatchMove.mockResolvedValue(ok({ moved: 2 }));
  mocks.flashcardBatchDelete.mockResolvedValue(ok({ deleted: 1 }));
});

describe('write tool approval flags', () => {
  it('flags every write tool as needing approval', () => {
    for (const tool of allTools) {
      expect(tool.needsApproval).toBe(true);
    }
  });
});

describe('create_deck', () => {
  it('validates the deck name at the input schema', async () => {
    expect(await acceptsToolInput(createDeckTool.inputSchema, { name: 'a'.repeat(128) })).toBe(
      true,
    );
    expect(await acceptsToolInput(createDeckTool.inputSchema, { name: 'a'.repeat(129) })).toBe(
      false,
    );
  });

  it('creates a personal deck through the deck controller with the stored context', async () => {
    const result = await withContext(contextA, () =>
      createDeckTool.execute({ name: 'Biology', description: 'Cells and plants' }, options),
    );

    expect(mocks.deckCreate).toHaveBeenCalledWith(
      { name: 'Biology', description: 'Cells and plants' },
      contextA,
    );
    const body = mocks.deckCreate.mock.calls[0]?.[0];
    expect(body).not.toHaveProperty('visibility');
    expect(body).not.toHaveProperty('groupIds');
    expect(result).toEqual({
      type: 'deck_created',
      deck: {
        id: 'deck-1',
        name: 'Biology',
        description: 'Cells and plants',
        cardCount: 4,
        visibility: 'personal',
      },
    });
  });

  it('omits description when the caller gives none', async () => {
    await withContext(contextA, () => createDeckTool.execute({ name: 'Biology' }, options));

    expect(mocks.deckCreate).toHaveBeenCalledWith({ name: 'Biology' }, contextA);
  });
});

describe('update_deck', () => {
  it('requires at least one field at the input schema', async () => {
    expect(await acceptsToolInput(updateDeckTool.inputSchema, { deckId: 'deck-1' })).toBe(false);
    expect(
      await acceptsToolInput(updateDeckTool.inputSchema, { deckId: DECK_ID, name: 'Biology' }),
    ).toBe(true);
  });

  it('updates only the given fields', async () => {
    const result = await withContext(contextA, () =>
      updateDeckTool.execute({ deckId: 'deck-1', name: ' Updated ' }, options),
    );

    expect(mocks.deckUpdate).toHaveBeenCalledWith('deck-1', { name: ' Updated ' }, contextA);
    expect(result).toMatchObject({ type: 'deck_updated', deck: { id: 'deck-1' } });
  });

  it('accepts a description-only update', async () => {
    await withContext(contextA, () =>
      updateDeckTool.execute({ deckId: 'deck-1', description: 'New description' }, options),
    );

    expect(mocks.deckUpdate).toHaveBeenCalledWith(
      'deck-1',
      { description: 'New description' },
      contextA,
    );
  });

  it('rejects an empty deck update without calling the controller', async () => {
    const result = await withContext(contextA, () =>
      updateDeckTool.execute({ deckId: 'deck-1' }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.deckUpdate).not.toHaveBeenCalled();
  });
});

describe('delete_deck', () => {
  it('calls only the deck delete controller with the stored context', async () => {
    const result = await withContext(contextA, () =>
      deleteDeckTool.execute({ deckId: 'deck-1' }, options),
    );

    expect(mocks.deckDelete).toHaveBeenCalledWith('deck-1', contextA);
    expect(mocks.deckCreate).not.toHaveBeenCalled();
    expect(mocks.deckUpdate).not.toHaveBeenCalled();
    expect(result).toEqual({ type: 'deck_deleted', deckId: 'deck-1' });
  });
});

describe('add_flashcards', () => {
  it('adds cards through bulkCreate with a stable UUID idempotency key', async () => {
    const input = {
      deckId: 'deck-1',
      cards: [
        { front: 'Secret front one', back: 'Secret back one' },
        { front: 'Secret front two', back: 'Secret back two' },
      ],
    };
    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute(input, { ...options, toolCallId: 'call-42' }),
    );

    const call = mocks.flashcardBulkCreate.mock.calls[0];
    expect(call?.[1]).toBe(contextA);
    expect(call?.[0]).toMatchObject({ deckId: 'deck-1', cards: input.cards });
    expect(call?.[0].idempotencyKey).toMatch(UUID_V4);
    expect(result).toEqual({
      type: 'cards_added',
      deckId: 'deck-1',
      added: 2,
      flashcardIds: ['card-1', 'card-2'],
    });
    expect(JSON.stringify(mocks.enqueueTrace.mock.calls)).not.toContain('Secret front one');

    await withContext(contextA, () =>
      addFlashcardsTool.execute(input, { ...options, toolCallId: 'call-42' }),
    );
    await withContext(contextA, () =>
      addFlashcardsTool.execute(input, { ...options, toolCallId: 'call-43' }),
    );
    const keys = mocks.flashcardBulkCreate.mock.calls.map(([callBody]) => callBody.idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('accepts 50 cards', async () => {
    const batch = cards(50);
    mocks.flashcardBulkCreate.mockResolvedValue(
      ok(batch.map((_, index) => ({ id: `card-${index}` }))),
    );

    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: batch }, options),
    );

    expect(mocks.flashcardBulkCreate).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ type: 'cards_added', deckId: 'deck-1', added: 50 });
  });

  it('refuses an add batch of 51 cards before any controller call', async () => {
    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(51) }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardBulkCreate).not.toHaveBeenCalled();
  });

  it('refuses zero cards before any controller call', async () => {
    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: [] }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardBulkCreate).not.toHaveBeenCalled();
  });

  it('answers INTERNAL_SERVER when the controller returns an unexpected shape', async () => {
    mocks.flashcardBulkCreate.mockResolvedValue(ok({ not: 'an array' }));

    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(1) }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
  });

  it('accepts non-array controller data only through the array guard, not a non-array iterable', async () => {
    mocks.flashcardBulkCreate.mockResolvedValue(ok(new Set([{ id: 'card-1' }])));

    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(1) }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
  });

  it('answers INTERNAL_SERVER when a returned card row has no id', async () => {
    mocks.flashcardBulkCreate.mockResolvedValue(ok([{ front: 'No id' }]));

    const result = await withContext(contextA, () =>
      addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(1) }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
  });

  it('accepts 5000-character card text and rejects 5001 at the input schema', async () => {
    expect(
      await acceptsToolInput(addFlashcardsTool.inputSchema, {
        deckId: DECK_ID,
        cards: [{ front: 'a'.repeat(5000), back: 'b' }],
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(addFlashcardsTool.inputSchema, {
        deckId: DECK_ID,
        cards: [{ front: 'a'.repeat(5001), back: 'b' }],
      }),
    ).toBe(false);
  });
});

describe('update_flashcard', () => {
  it('requires at least one field at the input schema', async () => {
    expect(await acceptsToolInput(updateFlashcardTool.inputSchema, { flashcardId: 'card-1' })).toBe(
      false,
    );
    expect(
      await acceptsToolInput(updateFlashcardTool.inputSchema, {
        flashcardId: CARD_ID,
        front: 'New front',
      }),
    ).toBe(true);
  });

  it('updates one card front through the flashcard controller', async () => {
    const result = await withContext(contextA, () =>
      updateFlashcardTool.execute({ flashcardId: 'card-1', front: 'New front' }, options),
    );

    expect(mocks.flashcardUpdate).toHaveBeenCalledWith('card-1', { front: 'New front' }, contextA);
    expect(result).toEqual({
      type: 'flashcard_updated',
      flashcardId: 'card-1',
      front: 'New front',
      back: 'Old back',
    });
  });

  it('accepts a back-only update', async () => {
    mocks.flashcardUpdate.mockResolvedValue(
      ok({ id: 'card-1', front: 'Old front', back: 'New back' }),
    );

    await withContext(contextA, () =>
      updateFlashcardTool.execute({ flashcardId: 'card-1', back: 'New back' }, options),
    );

    expect(mocks.flashcardUpdate).toHaveBeenCalledWith('card-1', { back: 'New back' }, contextA);
  });

  it('rejects an empty flashcard update without calling the controller', async () => {
    const result = await withContext(contextA, () =>
      updateFlashcardTool.execute({ flashcardId: 'card-1' }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardUpdate).not.toHaveBeenCalled();
  });
});

describe('move_flashcards', () => {
  it('moves cards through batchMove with the stored context', async () => {
    const result = await withContext(contextA, () =>
      moveFlashcardsTool.execute(
        {
          sourceDeckId: 'deck-1',
          targetDeckId: 'deck-2',
          flashcardIds: ['card-1', 'card-2'],
        },
        options,
      ),
    );

    expect(mocks.flashcardBatchMove).toHaveBeenCalledWith(
      { ids: ['card-1', 'card-2'], sourceDeckId: 'deck-1', targetDeckId: 'deck-2' },
      contextA,
    );
    expect(result).toEqual({
      type: 'cards_moved',
      moved: 2,
      sourceDeckId: 'deck-1',
      targetDeckId: 'deck-2',
    });
  });

  it('accepts 50 card IDs', async () => {
    const ids = cardIds(50);
    mocks.flashcardBatchMove.mockResolvedValue(ok({ moved: 50 }));

    const result = await withContext(contextA, () =>
      moveFlashcardsTool.execute(
        { sourceDeckId: 'deck-1', targetDeckId: 'deck-2', flashcardIds: ids },
        options,
      ),
    );

    expect(mocks.flashcardBatchMove).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ type: 'cards_moved', moved: 50 });
  });

  it.each([
    ['51 cards', 51],
    ['zero cards', 0],
  ])('refuses %s before any controller call', async (_label, count) => {
    const result = await withContext(contextA, () =>
      moveFlashcardsTool.execute(
        { sourceDeckId: 'deck-1', targetDeckId: 'deck-2', flashcardIds: cardIds(count) },
        options,
      ),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardBatchMove).not.toHaveBeenCalled();
  });
});

describe('delete_flashcards', () => {
  it('deletes cards through batchDelete with the stored context', async () => {
    const result = await withContext(contextA, () =>
      deleteFlashcardsTool.execute({ flashcardIds: ['card-1'] }, options),
    );

    expect(mocks.flashcardBatchDelete).toHaveBeenCalledWith({ ids: ['card-1'] }, contextA);
    expect(result).toEqual({ type: 'cards_deleted', deleted: 1 });
  });

  it('accepts 50 card IDs', async () => {
    const ids = cardIds(50);
    mocks.flashcardBatchDelete.mockResolvedValue(ok({ deleted: 50 }));

    const result = await withContext(contextA, () =>
      deleteFlashcardsTool.execute({ flashcardIds: ids }, options),
    );

    expect(mocks.flashcardBatchDelete).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ type: 'cards_deleted', deleted: 50 });
  });

  it.each([
    ['51 cards', 51],
    ['zero cards', 0],
  ])('refuses %s before any controller call', async (_label, count) => {
    const result = await withContext(contextA, () =>
      deleteFlashcardsTool.execute({ flashcardIds: cardIds(count) }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardBatchDelete).not.toHaveBeenCalled();
  });
});

describe('write tool error mapping', () => {
  it.each(['FORBIDDEN', 'NOT_FOUND', 'UNPROCESSABLE_ENTITY', 'USAGE_LIMIT_EXCEEDED'])(
    'keeps the controller failure code %s',
    async (code) => {
      mocks.deckCreate.mockResolvedValueOnce(failure(code, 403));

      const result = await withContext(contextA, () =>
        createDeckTool.execute({ name: 'Biology' }, options),
      );

      expect(isErrorResult(result, code)).toBe(true);
    },
  );

  it('maps a thrown AppError to its code', async () => {
    mocks.deckCreate.mockRejectedValueOnce(new AppError('USAGE_LIMIT_EXCEEDED'));

    const result = await withContext(contextA, () =>
      createDeckTool.execute({ name: 'Biology' }, options),
    );

    expect(result).toEqual({ type: 'error', error: 'USAGE_LIMIT_EXCEEDED' });
  });

  it('maps an unexpected throw to INTERNAL_SERVER without leaking its message', async () => {
    mocks.deckCreate.mockRejectedValueOnce(new Error('connection refused to 10.0.0.5'));

    const result = await withContext(contextA, () =>
      createDeckTool.execute({ name: 'Biology' }, options),
    );

    expect(result).toEqual({ type: 'error', error: 'INTERNAL_SERVER' });
    expect(JSON.stringify(result)).not.toContain('10.0.0.5');
  });
});

describe('write tool caller identity', () => {
  it('refuses every write tool without a request context', async () => {
    const results = [
      await createDeckTool.execute({ name: 'Biology' }, options),
      await updateDeckTool.execute({ deckId: 'deck-1', name: 'Biology' }, options),
      await deleteDeckTool.execute({ deckId: 'deck-1' }, options),
      await addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(1) }, options),
      await updateFlashcardTool.execute({ flashcardId: 'card-1', front: 'Front' }, options),
      await moveFlashcardsTool.execute(
        { sourceDeckId: 'deck-1', targetDeckId: 'deck-2', flashcardIds: ['card-1'] },
        options,
      ),
      await deleteFlashcardsTool.execute({ flashcardIds: ['card-1'] }, options),
    ];

    for (const result of results) expect(isErrorResult(result, 'UNAUTHORIZED')).toBe(true);
    for (const mock of [
      mocks.deckCreate,
      mocks.deckUpdate,
      mocks.deckDelete,
      mocks.flashcardBulkCreate,
      mocks.flashcardUpdate,
      mocks.flashcardBatchMove,
      mocks.flashcardBatchDelete,
    ]) {
      expect(mock).not.toHaveBeenCalled();
    }
  });

  it('uses the RequestContext from conversationStorage, never identity fields in tool input', async () => {
    const spoofed = {
      userId: contextB.userId,
      activeOrgId: contextB.activeOrgId,
      accountType: contextB.accountType,
      orgId: contextB.activeOrgId,
    };

    await withContext(contextA, async () => {
      await createDeckTool.execute({ name: 'Biology', ...spoofed }, options);
      await updateDeckTool.execute({ deckId: 'deck-1', name: 'Biology', ...spoofed }, options);
      await deleteDeckTool.execute({ deckId: 'deck-1', ...spoofed }, options);
      await addFlashcardsTool.execute({ deckId: 'deck-1', cards: cards(1), ...spoofed }, options);
      await updateFlashcardTool.execute(
        { flashcardId: 'card-1', front: 'Front', ...spoofed },
        options,
      );
      await moveFlashcardsTool.execute(
        {
          sourceDeckId: 'deck-1',
          targetDeckId: 'deck-2',
          flashcardIds: ['card-1'],
          ...spoofed,
        },
        options,
      );
      await deleteFlashcardsTool.execute({ flashcardIds: ['card-1'], ...spoofed }, options);
    });

    const calls = [
      mocks.deckCreate,
      mocks.deckUpdate,
      mocks.deckDelete,
      mocks.flashcardBulkCreate,
      mocks.flashcardUpdate,
      mocks.flashcardBatchMove,
      mocks.flashcardBatchDelete,
    ];
    for (const mock of calls) {
      expect(mock).toHaveBeenCalled();
      expect(mock.mock.calls.every((call) => call.includes(contextA))).toBe(true);
      expect(mock.mock.calls.some((call) => call.includes(contextB))).toBe(false);
    }
    const createBody = mocks.deckCreate.mock.calls[0]?.[0];
    expect(createBody).not.toHaveProperty('userId');
    expect(createBody).not.toHaveProperty('activeOrgId');
  });
});

describe('write tool data access', () => {
  it('contains no Supabase client, table query or RPC call in the tool modules', () => {
    const dir = join(process.cwd(), 'packages/server/src/agents/tools/write');
    const files = readdirSync(dir).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(11);
    const forbidden = [
      '@studiq/server/lib/supabase',
      'createClient',
      'createServiceClient',
      '.from(',
      '.rpc(',
    ];
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8');
      for (const pattern of forbidden) {
        expect(source.includes(pattern), `${file} contains ${pattern}`).toBe(false);
      }
    }
  });

  it('tells the model about the write, approval, batch and error rules', () => {
    expect(systemPrompt).toContain('Call the write tool for the change the user asked for');
    expect(systemPrompt).toContain('Every write tool asks the user for approval before it runs');
    expect(systemPrompt).toContain('at most 50 cards');
    expect(systemPrompt).toContain('add_flashcards for 1-50 cards in an existing deck');
    expect(systemPrompt).toContain('never claim success');
    expect(systemPrompt).toContain('nothing was written');
    expect(systemPrompt).toContain('Deleting a deck also deletes every card in it');
    expect(systemPrompt).toContain('create_topic for a new personal topic');
    expect(systemPrompt).toContain('Call list_topics before create_topic');
    expect(systemPrompt).toContain('update_flashcard_topics');
  });
});
