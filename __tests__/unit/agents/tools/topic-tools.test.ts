import { AccountType, type RequestContext } from '@studiq/authz';
import { listFlashcardsTool } from '@studiq/server/agents/tools/read/list-flashcards.tool';
import { listTopicsTool } from '@studiq/server/agents/tools/read/list-topics.tool';
import { addFlashcardsTool } from '@studiq/server/agents/tools/write/add-flashcards.tool';
import { createTopicTool } from '@studiq/server/agents/tools/write/create-topic.tool';
import { updateFlashcardTool } from '@studiq/server/agents/tools/write/update-flashcard.tool';
import { updateFlashcardTopicsTool } from '@studiq/server/agents/tools/write/update-flashcard-topics.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { AppError } from '@studiq/server/lib/errors';
import { isRecord } from '@studiq/server/lib/record';
import { asSchema, type ToolExecutionOptions } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  topicList: vi.fn(),
  topicCreate: vi.fn(),
  topicGetById: vi.fn(),
  flashcardList: vi.fn(),
  flashcardUpdate: vi.fn(),
  flashcardBulkCreate: vi.fn(),
  flashcardBatchTopics: vi.fn(),
  flashcardGetById: vi.fn(),
  deckGetById: vi.fn(),
  enqueueTrace: vi.fn(),
}));

vi.mock('@studiq/server/controllers/topic.controller', () => ({
  topicController: {
    list: mocks.topicList,
    create: mocks.topicCreate,
    getById: mocks.topicGetById,
  },
}));
vi.mock('@studiq/server/controllers/flashcard.controller', () => ({
  flashcardController: {
    list: mocks.flashcardList,
    update: mocks.flashcardUpdate,
    bulkCreate: mocks.flashcardBulkCreate,
    batchTopics: mocks.flashcardBatchTopics,
    getById: mocks.flashcardGetById,
  },
}));
vi.mock('@studiq/server/controllers/flashcard-deck.controller', () => ({
  flashcardDeckController: { getById: mocks.deckGetById },
}));
vi.mock('@studiq/server/lib/trace-queue', () => ({
  enqueueTrace: mocks.enqueueTrace,
}));

const options: ToolExecutionOptions<Record<string, unknown>> = {
  toolCallId: 'call-1',
  messages: [],
  context: {},
};

const ctx: RequestContext = {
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

function ok(data: unknown) {
  return { success: true, statusCode: 200, data };
}

function failure(error: string, statusCode = 404) {
  return { success: false, statusCode, error };
}

function withContext<T>(run: () => Promise<T>): Promise<T> {
  return conversationStorage.run({ conversationId: 'conv-1', requestContext: ctx }, run);
}

function isErrorResult(result: unknown, error: string): boolean {
  return isRecord(result) && result.type === 'error' && result.error === error;
}

async function acceptsToolInput(
  schema: Parameters<typeof asSchema>[0],
  value: unknown,
): Promise<boolean> {
  const validate = asSchema(schema).validate;
  if (!validate) throw new Error('the tool input schema has no validate function');
  return (await validate(value)).success;
}

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function uuidList(count: number): string[] {
  return Array.from({ length: count }, (_, index) => uuid(index + 1));
}

const topicRow = {
  id: uuid(901),
  name: 'Cell biology',
  flashcard_count: 3,
  visibility: 'group',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.topicList.mockResolvedValue(
    ok({ items: [topicRow], hasMore: false, nextCursor: null, total: 1 }),
  );
  mocks.topicCreate.mockResolvedValue(
    ok({ id: uuid(902), name: 'Biology', visibility: 'personal' }),
  );
  mocks.topicGetById.mockResolvedValue(ok({ id: uuid(901), name: 'Cell biology' }));
  mocks.deckGetById.mockResolvedValue(ok({ id: uuid(903), name: 'Biology deck' }));
  mocks.flashcardList.mockResolvedValue(ok({ items: [], hasMore: false, nextCursor: null }));
  mocks.flashcardUpdate.mockResolvedValue(ok({ id: uuid(904), front: 'Q', back: 'A' }));
  mocks.flashcardBulkCreate.mockResolvedValue(ok([{ id: uuid(905) }]));
  mocks.flashcardBatchTopics.mockResolvedValue(ok({ updated: 2 }));
});

describe('list_topics', () => {
  it('passes the query, cursor and page size to the topic controller with the stored context', async () => {
    const result = await withContext(() =>
      listTopicsTool.execute({ query: 'bio', cursor: 'cursor-1' }, options),
    );

    expect(mocks.topicList).toHaveBeenCalledWith({ q: 'bio', cursor: 'cursor-1', limit: 20 }, ctx);
    expect(result).toEqual({
      type: 'topic_list',
      topics: [{ id: uuid(901), name: 'Cell biology', flashcardCount: 3, visibility: 'group' }],
      hasMore: false,
      nextCursor: null,
      total: 1,
    });
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'tool_call',
        label: 'list_topics start',
        data: { hasQuery: true, hasCursor: true },
      }),
    );
  });

  it('cuts a page to 20 topics and keeps hasMore true when the controller sends more', async () => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      ...topicRow,
      id: uuid(index + 1),
      name: `Topic ${index}`,
    }));
    mocks.topicList.mockResolvedValue(ok({ items, hasMore: false, nextCursor: 'next', total: 25 }));

    const result = await withContext(() => listTopicsTool.execute({}, options));

    expect(isRecord(result) && Array.isArray(result.topics) ? result.topics : []).toHaveLength(20);
    expect(result).toMatchObject({ hasMore: true, nextCursor: 'next' });
  });

  it('drops a malformed topic row and keeps valid rows', async () => {
    mocks.topicList.mockResolvedValue(
      ok({
        items: [null, 'not a record', { id: uuid(901) }, { name: 'No id' }, topicRow],
        hasMore: false,
        nextCursor: null,
      }),
    );

    const result = await withContext(() => listTopicsTool.execute({}, options));

    expect(result).toMatchObject({
      topics: [{ id: uuid(901), name: 'Cell biology', flashcardCount: 3, visibility: 'group' }],
    });
  });

  it('maps controller failures and thrown errors to the stated error shape', async () => {
    mocks.topicList.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(await withContext(() => listTopicsTool.execute({}, options)), 'FORBIDDEN'),
    ).toBe(true);

    mocks.topicList.mockRejectedValueOnce(new AppError('BAD_REQUEST'));
    expect(
      isErrorResult(await withContext(() => listTopicsTool.execute({}, options)), 'BAD_REQUEST'),
    ).toBe(true);
  });
});

describe('create_topic', () => {
  it('needs approval and creates a personal topic from the trimmed name', async () => {
    expect(createTopicTool.needsApproval).toBe(true);

    const result = await withContext(() =>
      createTopicTool.execute({ name: '  Biology  ' }, options),
    );

    expect(mocks.topicCreate).toHaveBeenCalledWith(
      { name: 'Biology', visibility: 'personal' },
      ctx,
    );
    expect(result).toEqual({
      type: 'topic_created',
      topic: { id: uuid(902), name: 'Biology' },
    });
  });

  it('rejects empty and overlong names before any controller call', async () => {
    expect(
      isErrorResult(
        await withContext(() => createTopicTool.execute({ name: '   ' }, options)),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(
      isErrorResult(
        await withContext(() => createTopicTool.execute({ name: 'a'.repeat(65) }, options)),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(mocks.topicCreate).not.toHaveBeenCalled();
  });

  it('validates the trimmed name at the input schema', async () => {
    expect(await acceptsToolInput(createTopicTool.inputSchema, { name: 'a' })).toBe(true);
    expect(await acceptsToolInput(createTopicTool.inputSchema, { name: ' a ' })).toBe(true);
    expect(await acceptsToolInput(createTopicTool.inputSchema, { name: 'a'.repeat(64) })).toBe(
      true,
    );
    expect(await acceptsToolInput(createTopicTool.inputSchema, { name: 'a'.repeat(65) })).toBe(
      false,
    );
    expect(await acceptsToolInput(createTopicTool.inputSchema, { name: '   ' })).toBe(false);
  });

  it('answers INTERNAL_SERVER when the controller returns an unexpected shape', async () => {
    const malformed: unknown[] = [null, 'not a record', { id: uuid(1) }, { name: 'No id' }];
    for (const data of malformed) {
      mocks.topicCreate.mockResolvedValueOnce(ok(data));
      const result = await withContext(() => createTopicTool.execute({ name: 'Biology' }, options));
      expect(isErrorResult(result, 'INTERNAL_SERVER'), JSON.stringify(data)).toBe(true);
    }
  });

  it('traces only the presence of the name, never its text', async () => {
    await withContext(() => createTopicTool.execute({ name: 'Secret Topic Name' }, options));

    expect(JSON.stringify(mocks.enqueueTrace.mock.calls)).not.toContain('Secret Topic Name');
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        label: 'create_topic start',
        data: { hasName: true },
      }),
    );
  });

  it('maps controller failures to their code', async () => {
    mocks.topicCreate.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(
        await withContext(() => createTopicTool.execute({ name: 'Biology' }, options)),
        'FORBIDDEN',
      ),
    ).toBe(true);
  });
});

describe('update_flashcard_topics', () => {
  it('needs approval and forwards ids, topics and operation to batchTopics', async () => {
    expect(updateFlashcardTopicsTool.needsApproval).toBe(true);
    const flashcardIds = uuidList(2);
    const topicIds = [uuid(701), uuid(702)];

    const result = await withContext(() =>
      updateFlashcardTopicsTool.execute({ flashcardIds, topicIds, operation: 'add' }, options),
    );

    expect(mocks.flashcardBatchTopics).toHaveBeenCalledWith(
      { ids: flashcardIds, topicIds, operation: 'add' },
      ctx,
    );
    expect(result).toEqual({ type: 'flashcard_topics_updated', updated: 2, operation: 'add' });
  });

  it('refuses more than 50 card IDs or more than 50 topic IDs before the controller', async () => {
    expect(
      isErrorResult(
        await withContext(() =>
          updateFlashcardTopicsTool.execute(
            { flashcardIds: uuidList(51), topicIds: [uuid(701)], operation: 'set' },
            options,
          ),
        ),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(
      isErrorResult(
        await withContext(() =>
          updateFlashcardTopicsTool.execute(
            { flashcardIds: [uuid(701)], topicIds: uuidList(51), operation: 'set' },
            options,
          ),
        ),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(mocks.flashcardBatchTopics).not.toHaveBeenCalled();
  });

  it('accepts 1-50 cards and 0-50 topics at the input schema', async () => {
    expect(
      await acceptsToolInput(updateFlashcardTopicsTool.inputSchema, {
        flashcardIds: uuidList(50),
        topicIds: uuidList(50),
        operation: 'set',
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateFlashcardTopicsTool.inputSchema, {
        flashcardIds: uuidList(1),
        topicIds: [],
        operation: 'set',
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateFlashcardTopicsTool.inputSchema, {
        flashcardIds: uuidList(51),
        topicIds: [],
        operation: 'set',
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateFlashcardTopicsTool.inputSchema, {
        flashcardIds: uuidList(1),
        topicIds: uuidList(51),
        operation: 'set',
      }),
    ).toBe(false);
  });

  it('maps controller failures to their code', async () => {
    mocks.flashcardBatchTopics.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(
        await withContext(() =>
          updateFlashcardTopicsTool.execute(
            { flashcardIds: [uuid(701)], topicIds: [], operation: 'remove' },
            options,
          ),
        ),
        'FORBIDDEN',
      ),
    ).toBe(true);
  });
});

describe('update_flashcard with topicIds', () => {
  it('accepts topicIds alone at the schema and forwards them to the controller', async () => {
    const topicIds = [uuid(701)];
    expect(
      await acceptsToolInput(updateFlashcardTool.inputSchema, {
        flashcardId: uuid(704),
        topicIds,
      }),
    ).toBe(true);

    const result = await withContext(() =>
      updateFlashcardTool.execute({ flashcardId: uuid(704), topicIds }, options),
    );

    expect(mocks.flashcardUpdate).toHaveBeenCalledWith(uuid(704), { topicIds }, ctx);
    expect(result).toEqual({
      type: 'flashcard_updated',
      flashcardId: uuid(704),
      front: 'Q',
      back: 'A',
    });
  });

  it('refuses more than 50 topic IDs before any controller call', async () => {
    const result = await withContext(() =>
      updateFlashcardTool.execute({ flashcardId: uuid(704), topicIds: uuidList(51) }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardUpdate).not.toHaveBeenCalled();
  });

  it('rejects an update with no front, back or topicIds', async () => {
    expect(
      await acceptsToolInput(updateFlashcardTool.inputSchema, { flashcardId: uuid(704) }),
    ).toBe(false);
    const result = await withContext(() =>
      updateFlashcardTool.execute({ flashcardId: uuid(704) }, options),
    );
    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardUpdate).not.toHaveBeenCalled();
  });
});

describe('add_flashcards with topicIds', () => {
  it('forwards optional topicIds to bulkCreate', async () => {
    const topicIds = [uuid(701), uuid(702)];

    await withContext(() =>
      addFlashcardsTool.execute(
        { deckId: uuid(903), cards: [{ front: 'Q', back: 'A' }], topicIds },
        options,
      ),
    );

    expect(mocks.flashcardBulkCreate).toHaveBeenCalledWith(
      expect.objectContaining({ deckId: uuid(903), topicIds }),
      ctx,
    );
  });

  it('refuses more than 50 topic IDs before any controller call', async () => {
    const result = await withContext(() =>
      addFlashcardsTool.execute(
        {
          deckId: uuid(903),
          cards: [{ front: 'Q', back: 'A' }],
          topicIds: uuidList(51),
        },
        options,
      ),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardBulkCreate).not.toHaveBeenCalled();
  });

  it('rejects more than 50 topic IDs at the input schema', async () => {
    expect(
      await acceptsToolInput(addFlashcardsTool.inputSchema, {
        deckId: uuid(903),
        cards: [{ front: 'Q', back: 'A' }],
        topicIds: uuidList(51),
      }),
    ).toBe(false);
  });
});

describe('list_flashcards filters', () => {
  it('passes deckIds, topicIds, untagged, sort and cursor filters to the controller', async () => {
    const deckIds = [uuid(801), uuid(802)];
    const topicIds = [uuid(701), uuid(702)];

    await withContext(() =>
      listFlashcardsTool.execute(
        {
          query: 'cell',
          deckIds,
          topicIds,
          untagged: false,
          sortBy: 'front',
          sortOrder: 'asc',
          cursor: 'c-1',
        },
        options,
      ),
    );

    expect(mocks.flashcardList).toHaveBeenCalledWith(ctx, {
      q: 'cell',
      deckIds,
      topicIds,
      untagged: false,
      sortBy: 'front',
      sortOrder: 'asc',
      cursor: 'c-1',
      limit: 20,
    });
  });

  it('passes an untagged-only filter without a topic filter', async () => {
    await withContext(() => listFlashcardsTool.execute({ untagged: true }, options));

    expect(mocks.flashcardList).toHaveBeenCalledWith(ctx, { untagged: true, limit: 20 });
  });

  it('rejects untagged=true combined with topicIds before any controller call', async () => {
    const result = await withContext(() =>
      listFlashcardsTool.execute({ untagged: true, topicIds: [uuid(701)] }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.flashcardList).not.toHaveBeenCalled();
    expect(
      await acceptsToolInput(listFlashcardsTool.inputSchema, {
        untagged: true,
        topicIds: [uuid(701)],
      }),
    ).toBe(false);
  });

  it('refuses more than 50 deck or topic IDs before any controller call', async () => {
    expect(
      isErrorResult(
        await withContext(() => listFlashcardsTool.execute({ deckIds: uuidList(51) }, options)),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(
      isErrorResult(
        await withContext(() => listFlashcardsTool.execute({ topicIds: uuidList(51) }, options)),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(mocks.flashcardList).not.toHaveBeenCalled();
    expect(await acceptsToolInput(listFlashcardsTool.inputSchema, { deckIds: uuidList(51) })).toBe(
      false,
    );
    expect(await acceptsToolInput(listFlashcardsTool.inputSchema, { topicIds: uuidList(51) })).toBe(
      false,
    );
  });
});
