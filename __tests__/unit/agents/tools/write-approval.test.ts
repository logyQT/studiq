import { AccountType, type RequestContext } from '@studiq/authz';
import { createDeckTool } from '@studiq/server/agents/tools/write/create-deck.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { convertToModelMessages, streamText, type UIMessage } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deckCreate: vi.fn(),
}));

vi.mock('@studiq/server/controllers/flashcard-deck.controller', () => ({
  flashcardDeckController: { create: mocks.deckCreate },
}));
vi.mock('@studiq/server/lib/trace-queue', () => ({ enqueueTrace: vi.fn() }));

const context: RequestContext = {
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

type DoStreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = DoStreamResult['stream'] extends ReadableStream<infer T> ? T : never;

function streamResult(
  parts: StreamPart[],
  finishReason: 'stop' | 'tool-calls' = 'stop',
): DoStreamResult {
  return {
    stream: convertArrayToReadableStream<StreamPart>([
      { type: 'stream-start', warnings: [] },
      ...parts,
      {
        type: 'finish',
        finishReason: { unified: finishReason, raw: finishReason },
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 5, text: 5, reasoning: 0 },
        },
      },
    ]),
  };
}

function textStream(text: string): DoStreamResult {
  return streamResult(
    [
      { type: 'text-start', id: 't1' },
      { type: 'text-delta', id: 't1', delta: text },
      { type: 'text-end', id: 't1' },
    ],
    'stop',
  );
}

function toolCallStream(): DoStreamResult {
  return streamResult(
    [
      {
        type: 'tool-call',
        toolCallId: 'call_1',
        toolName: 'create_deck',
        input: JSON.stringify({ name: 'Biology' }),
      },
    ],
    'tool-calls',
  );
}

function userMessages(): UIMessage[] {
  return [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Create a deck' }] }];
}

function continuation(approvalId: string, approved: boolean): UIMessage[] {
  return [
    ...userMessages(),
    {
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'tool-create_deck',
          toolCallId: 'call_1',
          state: 'approval-responded',
          input: { name: 'Biology' },
          approval: { id: approvalId, approved },
        },
      ],
    },
  ];
}

async function drain<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const parts: T[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

async function withContext<T>(run: () => Promise<T>): Promise<T> {
  return conversationStorage.run({ conversationId: 'conv-1', requestContext: context }, run);
}

async function firstApprovalId(): Promise<string> {
  const model = new MockLanguageModelV4({ doStream: toolCallStream() });
  const chunks = await withContext(async () => {
    const result = streamText({
      model,
      messages: await convertToModelMessages(userMessages()),
      tools: { create_deck: createDeckTool },
    });
    return drain(result.fullStream);
  });
  const request = chunks.find((chunk) => chunk.type === 'tool-approval-request');
  if (!request) throw new Error('the first stream emitted no approval request');
  return request.approvalId;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deckCreate.mockResolvedValue({
    success: true,
    statusCode: 201,
    data: {
      id: 'deck-1',
      name: 'Biology',
      description: null,
      flashcard_count: 0,
      visibility: 'personal',
    },
  });
});

describe('write tool approval flow', () => {
  it('emits an approval request and never executes the write tool', async () => {
    const model = new MockLanguageModelV4({ doStream: toolCallStream() });
    const chunks = await withContext(async () => {
      const result = streamText({
        model,
        messages: await convertToModelMessages(userMessages()),
        tools: { create_deck: createDeckTool },
      });
      return drain(result.fullStream);
    });

    const request = chunks.find((chunk) => chunk.type === 'tool-approval-request');
    expect(request).toMatchObject({
      type: 'tool-approval-request',
      toolCall: { toolCallId: 'call_1' },
    });
    expect(mocks.deckCreate).not.toHaveBeenCalled();
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('runs an approved write once and gives the model its result', async () => {
    const approvalId = await firstApprovalId();
    const model = new MockLanguageModelV4({ doStream: textStream('Deck created.') });

    const { chunks, text } = await withContext(async () => {
      const result = streamText({
        model,
        messages: await convertToModelMessages(continuation(approvalId, true)),
        tools: { create_deck: createDeckTool },
      });
      const streamed = await drain(result.fullStream);
      return { chunks: streamed, text: await result.text };
    });

    expect(mocks.deckCreate).toHaveBeenCalledOnce();
    expect(mocks.deckCreate).toHaveBeenCalledWith({ name: 'Biology' }, context);
    expect(JSON.stringify(chunks)).toContain('deck_created');
    expect(JSON.stringify(chunks)).toContain('deck-1');
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('deck_created');
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('deck-1');
    expect(text).toBe('Deck created.');
  });

  it('denies a rejected write: emits output-denied, runs nothing and sends the model execution-denied', async () => {
    const approvalId = await firstApprovalId();
    const model = new MockLanguageModelV4({ doStream: textStream('Cancelled.') });

    const { chunks, text } = await withContext(async () => {
      const result = streamText({
        model,
        messages: await convertToModelMessages(continuation(approvalId, false)),
        tools: { create_deck: createDeckTool },
      });
      const streamed = await drain(result.fullStream);
      return { chunks: streamed, text: await result.text };
    });

    expect(mocks.deckCreate).not.toHaveBeenCalled();
    const denied = chunks.find((chunk) => chunk.type === 'tool-output-denied');
    expect(denied).toMatchObject({ type: 'tool-output-denied', toolCallId: 'call_1' });
    expect(JSON.stringify(chunks)).not.toContain('deck_created');
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('execution-denied');
    expect(text).toBe('Cancelled.');
  });
});
