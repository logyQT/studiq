import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockSignedInUser,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { type FakeLlmApi, loadFakeLlm } from '#test/unit/qa/fake-llm-load';
import { POST as chatPost } from '@/app/(backend)/api/v1/ai/chat/route';

/**
 * The write tools of Agent Q against the real chat route and the real database,
 * with the fake inference server running in this process. The model proposes a
 * write, the first POST asks for approval and writes nothing, and the second
 * POST with the approval response executes or denies it.
 */

const FAKE_BASE_URL = vi.hoisted(() => {
  process.env.LLM_PROVIDER = 'fake';
  process.env.LLM_API_KEY = 'qa-fake-key';
  process.env.LLM_MODEL_NAME = 'qa-fake';
  process.env.LLM_BASE_URL = 'http://fake-llm.test/v1';
  return 'http://fake-llm.test/';
});

const APPROVED_PROMPT = 'STU-57 integration create approved deck';
const REJECTED_PROMPT = 'STU-57 integration create rejected deck';
const UPDATE_PROMPT = 'STU-57 integration update foreign deck';
const DELETE_PROMPT = 'STU-57 integration delete foreign deck';
const APPROVED_DECK_NAME = 'STU-57 Approved Deck';
const REJECTED_DECK_NAME = 'STU-57 Rejected Deck';

const streamChunkSchema = z.object({
  type: z.string(),
  approvalId: z.string().optional(),
  toolCallId: z.string().optional(),
  output: z.unknown().optional(),
});
type StreamChunk = z.infer<typeof streamChunkSchema>;

const sentSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
});

let teacher!: BeforeResult;
let foreign!: BeforeResult;
let llm!: FakeLlmApi;
const realFetch = globalThis.fetch;
const service = createServiceClient();

function parseChunks(body: string): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = streamChunkSchema.safeParse(JSON.parse(payload));
      if (parsed.success) chunks.push(parsed.data);
    } catch {
      // A keep-alive or malformed line is not a stream chunk.
    }
  }
  return chunks;
}

function userMessage(text: string) {
  return {
    id: `u-${text.replace(/[^a-z0-9]+/gi, '-')}`,
    role: 'user' as const,
    parts: [{ type: 'text' as const, text }],
  };
}

function assistantApproval(
  toolName: string,
  input: Record<string, unknown>,
  approvalId: string,
  toolCallId: string,
  approved: boolean,
) {
  return {
    id: `a-${approvalId}`,
    role: 'assistant' as const,
    parts: [
      {
        type: `tool-${toolName}`,
        toolCallId,
        state: 'approval-responded' as const,
        input,
        approval: { id: approvalId, approved },
      },
    ],
  };
}

async function postChat(messages: unknown[]) {
  const response = await chatPost(
    createNextRequest(
      'http://localhost/api/v1/ai/chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      },
      { active_org_id: teacher.orgId ?? '' },
    ),
  );
  const body = await response.text();
  return { status: response.status, body, chunks: parseChunks(body) };
}

function approvalOf(chunks: StreamChunk[], toolCallId: string): StreamChunk {
  const request = chunks.find((chunk) => chunk.type === 'tool-approval-request');
  if (request?.toolCallId !== toolCallId) {
    throw new Error(`no approval request for ${toolCallId}: ${JSON.stringify(chunks)}`);
  }
  if (!request.approvalId) throw new Error('the approval request has no approvalId');
  return request;
}

function toolMessageContent(index: number): string {
  const entry = llm.journal.list()[index];
  if (!entry) throw new Error(`no model request at index ${index}`);
  const sent = sentSchema.parse(entry.request);
  const content = sent.messages
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.stringify(message.content))
    .join('\n');
  return content;
}

async function teacherDeckRows(name: string) {
  const { data, error } = await service
    .from('flashcard_decks')
    .select('id, name, created_by, organization_id')
    .eq('name', name)
    .eq('organization_id', teacher.orgId ?? '');
  if (error) throw new Error(error.message);
  return data;
}

async function deckRow(id: string) {
  const { data, error } = await service
    .from('flashcard_decks')
    .select('id, name, created_by, organization_id')
    .eq('id', id)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

beforeAll(async () => {
  const modules = await loadFakeLlm();
  teacher = await before({ role: 'educator', org: `ai-actions-org-${Date.now()}` });
  foreign = await before({
    role: 'educator',
    org: `ai-actions-foreign-${Date.now()}`,
    decks: 2,
  });

  const orgId = teacher.orgId ?? '';
  const { data: pool, error: poolError } = await service
    .from('org_seat_pools')
    .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 1 })
    .select('id')
    .single();
  if (poolError) throw new Error(`[setup] seat pool failed: ${poolError.message}`);
  const { error: seatError } = await service
    .from('org_seat_assignments')
    .insert({ organization_id: orgId, pool_id: pool.id, user_id: teacher.user.id });
  if (seatError) throw new Error(`[setup] seat assignment failed: ${seatError.message}`);
  await mockSignedInUser({ email: teacher.email, password: teacher.user.password });

  const foreignUpdateDeck = foreign.created.decks[0] ?? '';
  const foreignDeleteDeck = foreign.created.decks[1] ?? '';
  if (!foreignUpdateDeck || !foreignDeleteDeck) {
    throw new Error('the foreign tenant has no seeded decks');
  }

  llm = new modules.FakeLlm([
    {
      key: 'STU-57:create-approved',
      case: 'STU-57',
      match: { lastUserContains: APPROVED_PROMPT, hasTools: true },
      maxTurns: 50,
      turns: [
        {
          usage: { input: 120, output: 40 },
          toolCalls: [
            {
              id: 'call_create_approved',
              name: 'create_deck',
              arguments: { name: APPROVED_DECK_NAME },
            },
          ],
        },
        {
          match: { hasToolResult: true },
          usage: { input: 140, output: 20 },
          content: 'Created the deck.',
        },
      ],
    },
    {
      key: 'STU-57:create-rejected',
      case: 'STU-57',
      match: { lastUserContains: REJECTED_PROMPT, hasTools: true },
      maxTurns: 50,
      turns: [
        {
          usage: { input: 120, output: 40 },
          toolCalls: [
            {
              id: 'call_create_rejected',
              name: 'create_deck',
              arguments: { name: REJECTED_DECK_NAME },
            },
          ],
        },
        {
          match: { hasToolResult: true },
          usage: { input: 140, output: 20 },
          content: 'Cancelled.',
        },
      ],
    },
    {
      key: 'STU-57:update-foreign',
      case: 'STU-57',
      match: { lastUserContains: UPDATE_PROMPT, hasTools: true },
      maxTurns: 50,
      turns: [
        {
          usage: { input: 120, output: 40 },
          toolCalls: [
            {
              id: 'call_update_foreign',
              name: 'update_deck',
              arguments: { deckId: foreignUpdateDeck, name: 'Hacked deck' },
            },
          ],
        },
        {
          match: { hasToolResult: true },
          usage: { input: 140, output: 20 },
          content: 'Update refused.',
        },
      ],
    },
    {
      key: 'STU-57:delete-foreign',
      case: 'STU-57',
      match: { lastUserContains: DELETE_PROMPT, hasTools: true },
      maxTurns: 50,
      turns: [
        {
          usage: { input: 120, output: 40 },
          toolCalls: [
            {
              id: 'call_delete_foreign',
              name: 'delete_deck',
              arguments: { deckId: foreignDeleteDeck },
            },
          ],
        },
        {
          match: { hasToolResult: true },
          usage: { input: 140, output: 20 },
          content: 'Delete refused.',
        },
      ],
    },
  ]);

  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    return request.url.startsWith(FAKE_BASE_URL) ? llm.handle(request) : realFetch(input, init);
  });
});

beforeEach(() => {
  llm.reset();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (teacher.orgId) await cleanupOrganizationDeep(teacher.orgId);
  if (foreign.orgId) await cleanupOrganizationDeep(foreign.orgId);
});

describe('AI chat route: approved flashcard writes', () => {
  it('creates a deck only after approval and gives the model the tool result', async () => {
    const first = await postChat([userMessage(APPROVED_PROMPT)]);
    expect(first.status).toBe(200);
    const request = approvalOf(first.chunks, 'call_create_approved');
    expect(await teacherDeckRows(APPROVED_DECK_NAME)).toEqual([]);

    const second = await postChat([
      userMessage(APPROVED_PROMPT),
      assistantApproval(
        'create_deck',
        { name: APPROVED_DECK_NAME },
        request.approvalId ?? '',
        'call_create_approved',
        true,
      ),
    ]);

    expect(second.status).toBe(200);
    expect(
      second.chunks.some(
        (chunk) =>
          chunk.type === 'tool-output-available' &&
          JSON.stringify(chunk.output).includes('deck_created'),
      ),
    ).toBe(true);
    expect(second.body).toContain('Created the deck.');
    const rows = await teacherDeckRows(APPROVED_DECK_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: APPROVED_DECK_NAME,
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
    });
    expect(llm.journal.list()).toHaveLength(2);
    expect(toolMessageContent(1)).toContain('deck_created');
    expect(toolMessageContent(1)).toContain(rows[0]?.id ?? '');
  });
});

describe('AI chat route: rejected and refused flashcard writes', () => {
  it('writes no deck when the user rejects the approval and tells the model it was denied', async () => {
    const first = await postChat([userMessage(REJECTED_PROMPT)]);
    expect(first.status).toBe(200);
    const request = approvalOf(first.chunks, 'call_create_rejected');
    expect(await teacherDeckRows(REJECTED_DECK_NAME)).toEqual([]);

    const second = await postChat([
      userMessage(REJECTED_PROMPT),
      assistantApproval(
        'create_deck',
        { name: REJECTED_DECK_NAME },
        request.approvalId ?? '',
        'call_create_rejected',
        false,
      ),
    ]);

    expect(second.status).toBe(200);
    expect(second.chunks.some((chunk) => chunk.type === 'tool-output-denied')).toBe(true);
    expect(second.body).toContain('Cancelled.');
    expect(await teacherDeckRows(REJECTED_DECK_NAME)).toEqual([]);
    expect(llm.journal.list()).toHaveLength(2);
    expect(toolMessageContent(1)).toContain('Tool call execution denied.');
  });

  it('keeps a foreign deck unchanged when the approved update is refused', async () => {
    const foreignDeckId = foreign.created.decks[0] ?? '';
    const beforeRow = await deckRow(foreignDeckId);
    const first = await postChat([userMessage(UPDATE_PROMPT)]);
    expect(first.status).toBe(200);
    const request = approvalOf(first.chunks, 'call_update_foreign');

    const second = await postChat([
      userMessage(UPDATE_PROMPT),
      assistantApproval(
        'update_deck',
        { deckId: foreignDeckId, name: 'Hacked deck' },
        request.approvalId ?? '',
        'call_update_foreign',
        true,
      ),
    ]);

    expect(second.status).toBe(200);
    const output = second.chunks.find((chunk) => chunk.type === 'tool-output-available')?.output;
    expect(JSON.stringify(output)).toMatch(/NOT_FOUND|FORBIDDEN/);
    const after = await deckRow(foreignDeckId);
    expect(after.name).toBe(beforeRow.name);
    expect(toolMessageContent(1)).toMatch(/NOT_FOUND|FORBIDDEN/);
  });

  it('keeps a foreign deck when the approved delete is refused', async () => {
    const foreignDeckId = foreign.created.decks[1] ?? '';
    const beforeRow = await deckRow(foreignDeckId);
    const first = await postChat([userMessage(DELETE_PROMPT)]);
    expect(first.status).toBe(200);
    const request = approvalOf(first.chunks, 'call_delete_foreign');

    const second = await postChat([
      userMessage(DELETE_PROMPT),
      assistantApproval(
        'delete_deck',
        { deckId: foreignDeckId },
        request.approvalId ?? '',
        'call_delete_foreign',
        true,
      ),
    ]);

    expect(second.status).toBe(200);
    const output = second.chunks.find((chunk) => chunk.type === 'tool-output-available')?.output;
    expect(JSON.stringify(output)).toMatch(/NOT_FOUND|FORBIDDEN/);
    const after = await deckRow(foreignDeckId);
    expect(after.name).toBe(beforeRow.name);
    expect(toolMessageContent(1)).toMatch(/NOT_FOUND|FORBIDDEN/);
  });
});
