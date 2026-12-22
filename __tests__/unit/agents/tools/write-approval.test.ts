import { AccountType, type RequestContext } from '@studiq/authz';
import { addQuestionsTool } from '@studiq/server/agents/tools/write/add-questions.tool';
import { createDeckTool } from '@studiq/server/agents/tools/write/create-deck.tool';
import { createQuestionBankTool } from '@studiq/server/agents/tools/write/create-question-bank.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { convertToModelMessages, streamText, type UIMessage } from 'ai';
import { MockLanguageModelV4, convertArrayToReadableStream } from 'ai/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deckCreate: vi.fn(),
  questionBankCreate: vi.fn(),
  questionImport: vi.fn(),
}));

vi.mock('@studiq/server/controllers/flashcard-deck.controller', () => ({
  flashcardDeckController: { create: mocks.deckCreate },
}));
vi.mock('@studiq/server/controllers/question-bank.controller', () => ({
  questionBankController: { create: mocks.questionBankCreate },
}));
vi.mock('@studiq/server/controllers/question-transfer.controller', () => ({
  questionTransferController: { importQuestions: mocks.questionImport },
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

const QUESTION_BANK_ID = '00000000-0000-4000-8000-000000000011';

const questionToolCases = [
  {
    toolName: 'create_question_bank' as const,
    tool: createQuestionBankTool,
    input: { name: 'Biology bank' } as Record<string, unknown>,
  },
  {
    toolName: 'add_questions' as const,
    tool: addQuestionsTool,
    input: {
      bankId: QUESTION_BANK_ID,
      questions: [{ type: 'open', content: 'What is 2+2?', modelAnswer: '4', answers: [] }],
    } as Record<string, unknown>,
  },
];

function namedToolCallStream(toolName: string, input: Record<string, unknown>): DoStreamResult {
  return streamResult(
    [
      {
        type: 'tool-call',
        toolCallId: 'call_q1',
        toolName,
        input: JSON.stringify(input),
      },
    ],
    'tool-calls',
  );
}

function namedContinuation(
  toolName: string,
  input: Record<string, unknown>,
  approvalId: string,
  approved: boolean,
): UIMessage[] {
  return [
    ...userMessages(),
    {
      id: 'a-q1',
      role: 'assistant',
      parts: [
        {
          type: `tool-${toolName}`,
          toolCallId: 'call_q1',
          state: 'approval-responded',
          input,
          approval: { id: approvalId, approved },
        },
      ],
    },
  ];
}

async function approvalIdForQuestionCase(entry: (typeof questionToolCases)[number]) {
  const model = new MockLanguageModelV4({
    doStream: namedToolCallStream(entry.toolName, entry.input),
  });
  const chunks = await withContext(async () => {
    const result = streamText({
      model,
      messages: await convertToModelMessages(userMessages()),
      tools: { [entry.toolName]: entry.tool },
    });
    return drain(result.fullStream);
  });
  const request = chunks.find((chunk) => chunk.type === 'tool-approval-request');
  if (!request)
    throw new Error(`the first stream emitted no approval request for ${entry.toolName}`);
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
  mocks.questionBankCreate.mockResolvedValue({
    success: true,
    statusCode: 201,
    data: {
      id: QUESTION_BANK_ID,
      name: 'Biology bank',
      description: null,
      question_count: 0,
      visibility: 'personal',
    },
  });
  mocks.questionImport.mockResolvedValue({
    success: true,
    statusCode: 201,
    data: { imported: 1 },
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

describe('question write tool approval flow', () => {
  it('emits an approval request for question writes and never executes the write tool', async () => {
    for (const entry of questionToolCases) {
      const model = new MockLanguageModelV4({
        doStream: namedToolCallStream(entry.toolName, entry.input),
      });
      const chunks = await withContext(async () => {
        const result = streamText({
          model,
          messages: await convertToModelMessages(userMessages()),
          tools: { [entry.toolName]: entry.tool },
        });
        return drain(result.fullStream);
      });

      const request = chunks.find((chunk) => chunk.type === 'tool-approval-request');
      expect(request, entry.toolName).toMatchObject({
        type: 'tool-approval-request',
        toolCall: { toolCallId: 'call_q1' },
      });
      expect(mocks.questionBankCreate).not.toHaveBeenCalled();
      expect(mocks.questionImport).not.toHaveBeenCalled();
      expect(model.doStreamCalls).toHaveLength(1);
    }
  });

  it('runs an approved question write once and gives the model its result', async () => {
    for (const entry of questionToolCases) {
      mocks.questionBankCreate.mockClear();
      mocks.questionImport.mockClear();
      const approvalId = await approvalIdForQuestionCase(entry);
      const model = new MockLanguageModelV4({ doStream: textStream('Done.') });

      const { chunks, text } = await withContext(async () => {
        const result = streamText({
          model,
          messages: await convertToModelMessages(
            namedContinuation(entry.toolName, entry.input, approvalId, true),
          ),
          tools: { [entry.toolName]: entry.tool },
        });
        const streamed = await drain(result.fullStream);
        return { chunks: streamed, text: await result.text };
      });

      if (entry.toolName === 'create_question_bank') {
        expect(mocks.questionBankCreate).toHaveBeenCalledOnce();
        expect(mocks.questionBankCreate).toHaveBeenCalledWith({ name: 'Biology bank' }, context);
        expect(JSON.stringify(chunks)).toContain('question_bank_created');
        expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('question_bank_created');
      } else {
        expect(mocks.questionImport).toHaveBeenCalledOnce();
        expect(mocks.questionImport).toHaveBeenCalledWith(
          QUESTION_BANK_ID,
          { questions: entry.input.questions },
          context,
        );
        expect(JSON.stringify(chunks)).toContain('questions_added');
        expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('questions_added');
      }
      expect(text).toBe('Done.');
    }
  });

  it('denies a rejected question write: emits output-denied, runs nothing and sends the model execution-denied', async () => {
    for (const entry of questionToolCases) {
      mocks.questionBankCreate.mockClear();
      mocks.questionImport.mockClear();
      const approvalId = await approvalIdForQuestionCase(entry);
      const model = new MockLanguageModelV4({ doStream: textStream('Cancelled.') });

      const { chunks, text } = await withContext(async () => {
        const result = streamText({
          model,
          messages: await convertToModelMessages(
            namedContinuation(entry.toolName, entry.input, approvalId, false),
          ),
          tools: { [entry.toolName]: entry.tool },
        });
        const streamed = await drain(result.fullStream);
        return { chunks: streamed, text: await result.text };
      });

      expect(mocks.questionBankCreate).not.toHaveBeenCalled();
      expect(mocks.questionImport).not.toHaveBeenCalled();
      const denied = chunks.find((chunk) => chunk.type === 'tool-output-denied');
      expect(denied, entry.toolName).toMatchObject({
        type: 'tool-output-denied',
        toolCallId: 'call_q1',
      });
      expect(JSON.stringify(chunks)).not.toContain('question_bank_created');
      expect(JSON.stringify(chunks)).not.toContain('questions_added');
      expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('execution-denied');
      expect(text).toBe('Cancelled.');
    }
  });
});
