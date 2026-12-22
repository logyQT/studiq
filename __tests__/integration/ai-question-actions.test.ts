import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { RequestContext } from '@studiq/authz';
import { addQuestionsTool } from '@studiq/server/agents/tools/write/add-questions.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { ToolExecutionOptions } from 'ai';
import { fixtureExplanation } from '#test/helpers/question-text';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  cleanupQuestions,
  cleanupTeacherAssignments,
  createServiceClient,
  mockSignedInUser,
} from '#test/integration/helpers';
import { createNextRequest, requiredAt } from '#test/integration/test-utils';
import { type FakeLlmApi, loadFakeLlm } from '#test/unit/qa/fake-llm-load';
import { POST as chatPost } from '@/app/(backend)/api/v1/ai/chat/route';

/**
 * The question write tools of Agent Q against the real chat route and the real
 * database, with the fake inference server running in this process. The model
 * proposes a write, the first POST asks for approval and writes nothing, and
 * the second POST with the approval response executes or denies it.
 */

const FAKE_BASE_URL = vi.hoisted(() => {
  process.env.LLM_PROVIDER = 'fake';
  process.env.LLM_API_KEY = 'qa-fake-key';
  process.env.LLM_MODEL_NAME = 'qa-fake';
  process.env.LLM_BASE_URL = 'http://fake-llm.test/v1';
  return 'http://fake-llm.test/';
});

vi.mock('@studiq/server/lib/rate-limiter', () => ({
  createRateLimiter: () => ({
    check: () => ({ allowed: true, retryAfterMs: 0 }),
  }),
}));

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

interface FixtureSpec {
  key: string;
  prompt: string;
  toolName: string;
  input: Record<string, unknown>;
  reply: string;
  toolCallId: string;
}

let teacher!: BeforeResult;
let foreign!: BeforeResult;
let planStudentA!: BeforeResult;
let planStudentB!: BeforeResult;
let llm!: FakeLlmApi;
let teacherContext!: RequestContext;
const realFetch = globalThis.fetch;
const service = createServiceClient();

let seedBankId!: string;
let foreignBankId!: string;
let teacherTargetBankId!: string;
let deleteBankId!: string;
let publishedBankId!: string;
let planBankBId!: string;
let planKey!: string;
let planStudentAOriginalPlan!: string;
let planStudentBOriginalPlan!: string;

const teacherQuestionIds = () => teacher.created.questions;
const updateQuestionId = () => requiredAt(teacherQuestionIds(), 1, 'teacher question 1');
const moveQuestionId = () => requiredAt(teacherQuestionIds(), 2, 'teacher question 2');
const deleteQuestionId = () => requiredAt(teacherQuestionIds(), 3, 'teacher question 3');
const foreignQuestionId = () => requiredAt(foreign.created.questions, 0, 'foreign question 0');
const foreignQuestionId2 = () => requiredAt(foreign.created.questions, 1, 'foreign question 1');

const APPROVED_BANK = 'Q-2000 Approved Bank';
const REJECTED_BANK = 'Q-2000 Rejected Bank';
const PLAN_BANK_ONE = 'Q-2000 Plan Bank One';
const PLAN_BANK_TWO = 'Q-2000 Plan Bank Two';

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

async function postChat(messages: unknown[], activeOrgId: string | null = teacher.orgId) {
  const response = await chatPost(
    createNextRequest(
      'http://localhost/api/v1/ai/chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      },
      activeOrgId ? { active_org_id: activeOrgId } : {},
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

function toolOutput(chunks: StreamChunk[]): unknown {
  return chunks.find((chunk) => chunk.type === 'tool-output-available')?.output;
}

async function startApproval(
  prompt: string,
  toolCallId: string,
  activeOrgId: string | null = teacher.orgId,
) {
  const first = await postChat([userMessage(prompt)], activeOrgId);
  expect(first.status, first.body).toBe(200);
  return first;
}

async function continueApproval(
  prompt: string,
  toolCallId: string,
  toolName: string,
  input: Record<string, unknown>,
  approvalId: string,
  approved: boolean,
  activeOrgId: string | null = teacher.orgId,
) {
  const second = await postChat(
    [userMessage(prompt), assistantApproval(toolName, input, approvalId, toolCallId, approved)],
    activeOrgId,
  );
  expect(second.status, second.body).toBe(200);
  return second;
}

async function approveWrite(spec: FixtureSpec, activeOrgId: string | null = teacher.orgId) {
  const first = await startApproval(spec.prompt, spec.toolCallId, activeOrgId);
  const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
  const second = await continueApproval(
    spec.prompt,
    spec.toolCallId,
    spec.toolName,
    spec.input,
    approvalId,
    true,
    activeOrgId,
  );
  return { first, second };
}

function toolMessageContent(index: number): string {
  const entry = llm.journal.list()[index];
  if (!entry) throw new Error(`no model request at index ${index}`);
  const sent = sentSchema.parse(entry.request);
  return sent.messages
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.stringify(message.content))
    .join('\n');
}

async function bankRowsByName(name: string) {
  const { data, error } = await service
    .from('question_banks')
    .select('id, name, created_by, organization_id, visibility')
    .eq('name', name);
  if (error) throw new Error(error.message);
  return data;
}

async function bankExists(id: string): Promise<boolean> {
  const { data, error } = await service
    .from('question_banks')
    .select('id')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data !== null;
}

async function questionRow(id: string) {
  const { data, error } = await service
    .from('questions')
    .select('id, content, explanation, model_answer, bank_id, status, type')
    .eq('id', id)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

async function questionRowsInBank(bankId: string) {
  const { data, error } = await service
    .from('questions')
    .select('id, content, status')
    .eq('bank_id', bankId)
    .neq('status', 'deleted');
  if (error) throw new Error(error.message);
  return data;
}

async function optionsOf(questionId: string) {
  const { data, error } = await service
    .from('question_options')
    .select('content, is_correct, order_index')
    .eq('question_id', questionId)
    .order('order_index', { ascending: true });
  if (error) throw new Error(error.message);
  return data;
}

function mcqQuestion(label: string) {
  return {
    type: 'mcq' as const,
    content: `Q-2000 question ${label}`,
    explanation: fixtureExplanation(label),
    answers: [
      { content: `Option ${label} first`, isCorrect: true },
      { content: `Option ${label} second`, isCorrect: false },
    ],
  };
}

function openQuestion(label: string) {
  return {
    type: 'open' as const,
    content: `Q-2000 open question ${label}`,
    modelAnswer: `Model answer ${label}`,
    answers: [],
  };
}

function fixture(spec: FixtureSpec) {
  return {
    key: spec.key,
    case: 'Q-2000',
    maxTurns: 50,
    match: { lastUserContains: spec.prompt, hasTools: true },
    turns: [
      {
        usage: { input: 120, output: 40 },
        toolCalls: [
          {
            id: spec.toolCallId,
            name: spec.toolName,
            arguments: spec.input,
          },
        ],
      },
      {
        match: { hasToolResult: true },
        usage: { input: 140, output: 20 },
        content: spec.reply,
      },
    ],
  };
}

async function captureContext(activeOrgId: string): Promise<RequestContext> {
  let seen: RequestContext | undefined;
  const response = await withAuth(
    createNextRequest(
      'http://localhost/api/v1/example',
      { method: 'GET' },
      { active_org_id: activeOrgId },
    ),
    (ctx) => {
      seen = ctx;
      return Promise.resolve(toNextResponse({ success: true, statusCode: 200, data: null }));
    },
  );
  if (!seen) throw new Error(`withAuth did not reach the handler (status ${response.status})`);
  return seen;
}

const toolOptions: ToolExecutionOptions<Record<string, unknown>> = {
  toolCallId: 'direct-call',
  messages: [],
  context: {},
};

let fixtures: FixtureSpec[] = [];

beforeAll(async () => {
  const modules = await loadFakeLlm();
  const tag = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  teacher = await before({ role: 'educator', org: `q-actions-teacher-${tag}`, questions: 4 });
  foreign = await before({ role: 'educator', org: `q-actions-foreign-${tag}`, questions: 2 });
  planStudentA = await before({ role: 'student' });
  planStudentB = await before({ role: 'student' });

  const { data: pool, error: poolError } = await service
    .from('org_seat_pools')
    .insert({ organization_id: teacher.orgId ?? '', plan_key: 'ai_lite', total: 1 })
    .select('id')
    .single();
  if (poolError) throw new Error(`[setup] seat pool failed: ${poolError.message}`);
  const { error: seatError } = await service
    .from('org_seat_assignments')
    .insert({ organization_id: teacher.orgId ?? '', pool_id: pool.id, user_id: teacher.user.id });
  if (seatError) throw new Error(`[setup] seat assignment failed: ${seatError.message}`);

  const { data: seedQuestion, error: seedQuestionError } = await service
    .from('questions')
    .select('bank_id')
    .eq('id', requiredAt(teacher.created.questions, 0, 'teacher seed question'))
    .single();
  if (seedQuestionError) throw new Error(seedQuestionError.message);
  seedBankId = seedQuestion.bank_id;

  const { data: foreignQuestion, error: foreignQuestionError } = await service
    .from('questions')
    .select('bank_id')
    .eq('id', foreignQuestionId())
    .single();
  if (foreignQuestionError) throw new Error(foreignQuestionError.message);
  foreignBankId = foreignQuestion.bank_id;

  const { data: targetBank, error: targetBankError } = await service
    .from('question_banks')
    .insert({
      name: 'Q-2000 Target Bank',
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
      visibility: 'personal',
    })
    .select('id')
    .single();
  if (targetBankError) throw new Error(targetBankError.message);
  teacherTargetBankId = targetBank.id;

  const { data: deleteBank, error: deleteBankError } = await service
    .from('question_banks')
    .insert({
      name: 'Q-2000 Delete Bank',
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
      visibility: 'personal',
    })
    .select('id')
    .single();
  if (deleteBankError) throw new Error(deleteBankError.message);
  deleteBankId = deleteBank.id;

  const { data: publishedBank, error: publishedBankError } = await service
    .from('question_banks')
    .insert({
      name: 'Q-2000 Published Bank',
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
      visibility: 'personal',
    })
    .select('id')
    .single();
  if (publishedBankError) throw new Error(publishedBankError.message);
  publishedBankId = publishedBank.id;

  const { data: publishedQuestion, error: publishedQuestionError } = await service
    .from('questions')
    .insert({
      bank_id: publishedBankId,
      type: 'open',
      content: 'Q-2000 published question',
      model_answer: 'A model answer',
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
    })
    .select('id')
    .single();
  if (publishedQuestionError) throw new Error(publishedQuestionError.message);

  const { data: assignment, error: assignmentError } = await service
    .from('teacher_assignments')
    .insert({
      title: 'Q-2000 published assignment',
      organization_id: teacher.orgId,
      created_by: teacher.user.id,
      status: 'published',
    })
    .select('id')
    .single();
  if (assignmentError) throw new Error(assignmentError.message);

  const { error: linkError } = await service.from('assignment_questions').insert({
    assignment_id: assignment.id,
    question_id: publishedQuestion.id,
    order_index: 0,
  });
  if (linkError) throw new Error(linkError.message);

  planKey = `test-q-actions-${tag}`;
  const { data: planStudentAProfile } = await service
    .from('profiles')
    .select('personal_plan_key')
    .eq('id', planStudentA.user.id)
    .single();
  const { data: planStudentBProfile } = await service
    .from('profiles')
    .select('personal_plan_key')
    .eq('id', planStudentB.user.id)
    .single();
  planStudentAOriginalPlan = planStudentAProfile?.personal_plan_key ?? 'base';
  planStudentBOriginalPlan = planStudentBProfile?.personal_plan_key ?? 'base';

  const { error: planError } = await service.from('subscription_plans').insert({
    key: planKey,
    name: `Test question actions ${tag}`,
    price_monthly: 0,
    currency: 'PLN',
    sort_order: 999,
    scope: 'personal',
    is_active: true,
  });
  if (planError) throw new Error(`[plan] create failed: ${planError.message}`);
  const { error: planLimitsError } = await service.from('plan_limits').insert([
    { plan_key: planKey, limit_key: 'max_question_banks', limit_value: 1 },
    { plan_key: planKey, limit_key: 'max_questions', limit_value: 1 },
    { plan_key: planKey, limit_key: 'max_ai_tokens_per_month', limit_value: -1 },
  ]);
  if (planLimitsError) throw new Error(`[plan] limits failed: ${planLimitsError.message}`);
  const { error: planEntitlementError } = await service.from('plan_entitlements').insert({
    plan_key: planKey,
    entitlement_key: 'ai.chat',
  });
  if (planEntitlementError) {
    throw new Error(`[plan] entitlement failed: ${planEntitlementError.message}`);
  }
  const { error: assignPlanAError } = await service
    .from('profiles')
    .update({ personal_plan_key: planKey })
    .eq('id', planStudentA.user.id);
  if (assignPlanAError) throw new Error(assignPlanAError.message);
  const { error: assignPlanBError } = await service
    .from('profiles')
    .update({ personal_plan_key: planKey })
    .eq('id', planStudentB.user.id);
  if (assignPlanBError) throw new Error(assignPlanBError.message);

  const { data: planBankB, error: planBankBError } = await service
    .from('question_banks')
    .insert({
      name: 'Q-2000 Plan Bank B',
      created_by: planStudentB.user.id,
      organization_id: null,
      visibility: 'personal',
    })
    .select('id')
    .single();
  if (planBankBError) throw new Error(planBankBError.message);
  planBankBId = planBankB.id;

  await mockSignedInUser({ email: teacher.email, password: teacher.user.password });
  teacherContext = await captureContext(teacher.orgId ?? '');

  fixtures = [
    {
      key: 'Q-2000:create-approved',
      prompt: 'Q-2000 create bank approved',
      toolName: 'create_question_bank',
      input: { name: APPROVED_BANK },
      reply: 'Bank created.',
      toolCallId: 'call_q_create_approved',
    },
    {
      key: 'Q-2000:create-rejected',
      prompt: 'Q-2000 create bank rejected',
      toolName: 'create_question_bank',
      input: { name: REJECTED_BANK },
      reply: 'Cancelled.',
      toolCallId: 'call_q_create_rejected',
    },
    {
      key: 'Q-2000:add-valid',
      prompt: 'Q-2000 add questions valid',
      toolName: 'add_questions',
      input: {
        bankId: seedBankId,
        questions: [mcqQuestion('added'), openQuestion('added-open')],
      },
      reply: 'Questions added.',
      toolCallId: 'call_q_add_valid',
    },
    {
      key: 'Q-2000:update-question',
      prompt: 'Q-2000 update question',
      toolName: 'update_question',
      input: {
        questionId: updateQuestionId(),
        type: 'mcq',
        content: 'Q-2000 updated content',
        answers: [
          { content: 'New option one', isCorrect: true },
          { content: 'New option two', isCorrect: false },
        ],
        explanation: fixtureExplanation('updated-question'),
      },
      reply: 'Question updated.',
      toolCallId: 'call_q_update',
    },
    {
      key: 'Q-2000:move-question',
      prompt: 'Q-2000 move question',
      toolName: 'move_question',
      input: { questionId: moveQuestionId(), targetBankId: teacherTargetBankId },
      reply: 'Question moved.',
      toolCallId: 'call_q_move',
    },
    {
      key: 'Q-2000:delete-questions',
      prompt: 'Q-2000 delete questions',
      toolName: 'delete_questions',
      input: { questionIds: [deleteQuestionId(), foreignQuestionId()] },
      reply: 'Questions deleted.',
      toolCallId: 'call_q_delete_questions',
    },
    {
      key: 'Q-2000:update-foreign',
      prompt: 'Q-2000 update foreign question',
      toolName: 'update_question',
      input: { questionId: foreignQuestionId(), content: 'Hacked question' },
      reply: 'Update refused.',
      toolCallId: 'call_q_update_foreign',
    },
    {
      key: 'Q-2000:move-foreign',
      prompt: 'Q-2000 move foreign target',
      toolName: 'move_question',
      input: { questionId: moveQuestionId(), targetBankId: foreignBankId },
      reply: 'Move refused.',
      toolCallId: 'call_q_move_foreign',
    },
    {
      key: 'Q-2000:delete-foreign',
      prompt: 'Q-2000 delete foreign questions',
      toolName: 'delete_questions',
      input: { questionIds: [foreignQuestionId2(), foreignQuestionId()] },
      reply: 'Delete refused.',
      toolCallId: 'call_q_delete_foreign',
    },
    {
      key: 'Q-2000:delete-bank',
      prompt: 'Q-2000 delete bank',
      toolName: 'delete_question_bank',
      input: { bankId: deleteBankId },
      reply: 'Bank deleted.',
      toolCallId: 'call_q_delete_bank',
    },
    {
      key: 'Q-2000:delete-published-bank',
      prompt: 'Q-2000 delete published bank',
      toolName: 'delete_question_bank',
      input: { bankId: publishedBankId },
      reply: 'Bank delete refused.',
      toolCallId: 'call_q_delete_published_bank',
    },
    {
      key: 'Q-2000:plan-bank-first',
      prompt: 'Q-2000 plan bank first',
      toolName: 'create_question_bank',
      input: { name: PLAN_BANK_ONE },
      reply: 'Plan bank created.',
      toolCallId: 'call_q_plan_bank_first',
    },
    {
      key: 'Q-2000:plan-bank-second',
      prompt: 'Q-2000 plan bank second',
      toolName: 'create_question_bank',
      input: { name: PLAN_BANK_TWO },
      reply: 'Plan bank refused.',
      toolCallId: 'call_q_plan_bank_second',
    },
    {
      key: 'Q-2000:plan-questions-over',
      prompt: 'Q-2000 plan questions over',
      toolName: 'add_questions',
      input: {
        bankId: planBankBId,
        questions: [openQuestion('plan-one'), openQuestion('plan-two')],
      },
      reply: 'Plan questions refused.',
      toolCallId: 'call_q_plan_questions_over',
    },
  ];

  llm = new modules.FakeLlm(fixtures.map(fixture));

  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    return request.url.startsWith(FAKE_BASE_URL) ? llm.handle(request) : realFetch(input, init);
  });
});

beforeEach(async () => {
  llm.reset();
  await mockSignedInUser({ email: teacher.email, password: teacher.user.password });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await cleanupTeacherAssignments(teacher.user.id);
  await service
    .from('question_banks')
    .delete()
    .in('created_by', [
      teacher.user.id,
      foreign.user.id,
      planStudentA.user.id,
      planStudentB.user.id,
    ]);
  await cleanupQuestions(teacher.user.id);
  await cleanupQuestions(foreign.user.id);
  await cleanupQuestions(planStudentA.user.id);
  await cleanupQuestions(planStudentB.user.id);
  if (teacher.orgId) await cleanupOrganizationDeep(teacher.orgId);
  if (foreign.orgId) await cleanupOrganizationDeep(foreign.orgId);
  await service
    .from('profiles')
    .update({ personal_plan_key: planStudentAOriginalPlan })
    .eq('id', planStudentA.user.id);
  await service
    .from('profiles')
    .update({ personal_plan_key: planStudentBOriginalPlan })
    .eq('id', planStudentB.user.id);
  await service.from('plan_entitlements').delete().eq('plan_key', planKey);
  await service.from('plan_limits').delete().eq('plan_key', planKey);
  await service.from('subscription_plans').delete().eq('key', planKey);
});

describe('AI chat route: approved question bank writes', () => {
  it('creates a question bank only after approval and gives the model the tool result', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:create-approved');
    if (!spec) throw new Error('missing create-approved fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect(await bankRowsByName(APPROVED_BANK)).toEqual([]);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    const output = toolOutput(second.chunks);
    expect(JSON.stringify(output)).toContain('question_bank_created');
    expect(second.body).toContain('Bank created.');
    const rows = await bankRowsByName(APPROVED_BANK);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: APPROVED_BANK,
      created_by: teacher.user.id,
      organization_id: teacher.orgId,
      visibility: 'personal',
    });
    expect(llm.journal.list()).toHaveLength(2);
    expect(toolMessageContent(1)).toContain('question_bank_created');
    expect(toolMessageContent(1)).toContain(rows[0]?.id ?? '');
  });

  it('writes no bank when the user rejects the approval and tells the model it was denied', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:create-rejected');
    if (!spec) throw new Error('missing create-rejected fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect(await bankRowsByName(REJECTED_BANK)).toEqual([]);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      false,
    );

    expect(second.chunks.some((chunk) => chunk.type === 'tool-output-denied')).toBe(true);
    expect(second.body).toContain('Cancelled.');
    expect(await bankRowsByName(REJECTED_BANK)).toEqual([]);
    expect(llm.journal.list()).toHaveLength(2);
    expect(toolMessageContent(1)).toContain('Tool call execution denied.');
  });
});

describe('AI chat route: approved question writes', () => {
  it('adds a valid batch with ordered options and writes nothing before approval', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:add-valid');
    if (!spec) throw new Error('missing add-valid fixture');
    const beforeCount = (await questionRowsInBank(seedBankId)).length;
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect(await questionRowsInBank(seedBankId)).toHaveLength(beforeCount);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(JSON.stringify(toolOutput(second.chunks))).toContain('questions_added');
    const after = await questionRowsInBank(seedBankId);
    expect(after).toHaveLength(beforeCount + 2);
    const added = after.find((row) => row.content === 'Q-2000 question added');
    if (!added) throw new Error('the added mcq question is missing');
    expect(added.status).not.toBe('deleted');
    const options = await optionsOf(added.id);
    expect(options).toEqual([
      { content: 'Option added first', is_correct: true, order_index: 0 },
      { content: 'Option added second', is_correct: false, order_index: 1 },
    ]);
    const addedOpen = after.find((row) => row.content === 'Q-2000 open question added-open');
    expect(addedOpen).toBeTruthy();
  });

  it('updates a question and keeps the answer key out of the tool output', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:update-question');
    if (!spec) throw new Error('missing update-question fixture');
    const beforeRow = await questionRow(updateQuestionId());
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect((await questionRow(updateQuestionId())).content).toBe(beforeRow.content);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    const output = toolOutput(second.chunks);
    expect(output).toMatchObject({
      type: 'question_updated',
      questionId: updateQuestionId(),
      questionType: 'mcq',
      content: 'Q-2000 updated content',
      bankId: seedBankId,
    });
    const serializedOutput = JSON.stringify(output);
    expect(serializedOutput).not.toContain('explanation');
    expect(serializedOutput).not.toContain('modelAnswer');
    expect(serializedOutput).not.toContain('isCorrect');
    expect(serializedOutput).not.toContain('is_correct');
    expect(serializedOutput).not.toContain(fixtureExplanation('updated-question'));

    const updated = await questionRow(updateQuestionId());
    expect(updated.content).toBe('Q-2000 updated content');
    expect(updated.explanation).toBe(fixtureExplanation('updated-question'));
    const options = await optionsOf(updateQuestionId());
    expect(options).toEqual([
      { content: 'New option one', is_correct: true, order_index: 0 },
      { content: 'New option two', is_correct: false, order_index: 1 },
    ]);
  });

  it('moves a question to another bank', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:move-question');
    if (!spec) throw new Error('missing move-question fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect((await questionRow(moveQuestionId())).bank_id).toBe(seedBankId);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(toolOutput(second.chunks)).toEqual({
      type: 'question_moved',
      questionId: moveQuestionId(),
      targetBankId: teacherTargetBankId,
    });
    expect((await questionRow(moveQuestionId())).bank_id).toBe(teacherTargetBankId);
  });

  it('soft-deletes the caller questions and leaves a foreign question', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:delete-questions');
    if (!spec) throw new Error('missing delete-questions fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect((await questionRow(deleteQuestionId())).status).not.toBe('deleted');

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    const output = toolOutput(second.chunks);
    expect(output).toMatchObject({
      type: 'questions_deleted',
      deleted: 1,
      skipped: [{ id: foreignQuestionId(), reason: 'FORBIDDEN' }],
    });
    expect((await questionRow(deleteQuestionId())).status).toBe('deleted');
    expect((await questionRow(foreignQuestionId())).status).not.toBe('deleted');
  });

  it('refuses an update of a foreign question and keeps the row', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:update-foreign');
    if (!spec) throw new Error('missing update-foreign fixture');
    const beforeRow = await questionRow(foreignQuestionId());
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(JSON.stringify(toolOutput(second.chunks))).toMatch(/NOT_FOUND|FORBIDDEN/);
    expect((await questionRow(foreignQuestionId())).content).toBe(beforeRow.content);
    expect(toolMessageContent(1)).toMatch(/NOT_FOUND|FORBIDDEN/);
  });

  it('refuses a move to a foreign target bank and keeps the question', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:move-foreign');
    if (!spec) throw new Error('missing move-foreign fixture');
    const beforeRow = await questionRow(moveQuestionId());
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(JSON.stringify(toolOutput(second.chunks))).toMatch(/NOT_FOUND|FORBIDDEN/);
    expect((await questionRow(moveQuestionId())).bank_id).toBe(beforeRow.bank_id);
  });

  it('refuses every foreign question in a delete batch with FORBIDDEN', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:delete-foreign');
    if (!spec) throw new Error('missing delete-foreign fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(toolOutput(second.chunks)).toEqual({ type: 'error', error: 'FORBIDDEN' });
    expect((await questionRow(foreignQuestionId())).status).not.toBe('deleted');
    expect((await questionRow(foreignQuestionId2())).status).not.toBe('deleted');
  });

  it('deletes an unbound question bank only after approval', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:delete-bank');
    if (!spec) throw new Error('missing delete-bank fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';
    expect(await bankExists(deleteBankId)).toBe(true);

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(toolOutput(second.chunks)).toEqual({
      type: 'question_bank_deleted',
      bankId: deleteBankId,
    });
    expect(await bankExists(deleteBankId)).toBe(false);
  });

  it('refuses to delete a bank bound to a published assessment', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:delete-published-bank');
    if (!spec) throw new Error('missing delete-published-bank fixture');
    const first = await startApproval(spec.prompt, spec.toolCallId);
    const approvalId = approvalOf(first.chunks, spec.toolCallId).approvalId ?? '';

    const second = await continueApproval(
      spec.prompt,
      spec.toolCallId,
      spec.toolName,
      spec.input,
      approvalId,
      true,
    );

    expect(toolOutput(second.chunks)).toEqual({ type: 'error', error: 'CONFLICT' });
    expect(await bankExists(publishedBankId)).toBe(true);
  });
});

describe('AI question writes: validation and plan limits', () => {
  it('returns UNPROCESSABLE_ENTITY for a mixed invalid add batch and writes no question', async () => {
    const beforeRows = await questionRowsInBank(seedBankId);
    const result = await conversationStorage.run(
      { conversationId: 'q-2000-mixed', requestContext: teacherContext },
      () =>
        addQuestionsTool.execute(
          {
            bankId: seedBankId,
            questions: [
              openQuestion('mixed-valid'),
              { type: 'open' as const, content: 'Q-2000 mixed invalid', answers: [] },
            ],
          },
          toolOptions,
        ),
    );

    expect(result).toEqual({ type: 'error', error: 'UNPROCESSABLE_ENTITY' });
    expect(await questionRowsInBank(seedBankId)).toHaveLength(beforeRows.length);
  });

  it('refuses an add batch above 30 before any write', async () => {
    const beforeRows = await questionRowsInBank(seedBankId);
    const questions = Array.from({ length: 31 }, (_, index) => openQuestion(`over-${index}`));
    const result = await conversationStorage.run(
      { conversationId: 'q-2000-over-cap', requestContext: teacherContext },
      () => addQuestionsTool.execute({ bankId: seedBankId, questions }, toolOptions),
    );

    expect(result).toEqual({ type: 'error', error: 'UNPROCESSABLE_ENTITY' });
    expect(await questionRowsInBank(seedBankId)).toHaveLength(beforeRows.length);
  });

  it('enforces the question bank count plan limit with no row written', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:plan-bank-first');
    const secondSpec = fixtures.find((entry) => entry.key === 'Q-2000:plan-bank-second');
    if (!spec || !secondSpec) throw new Error('missing plan bank fixtures');
    await mockSignedInUser({
      email: planStudentA.email,
      password: planStudentA.user.password,
    });

    const firstRun = await approveWrite(spec, null);
    expect(JSON.stringify(toolOutput(firstRun.second.chunks))).toContain('question_bank_created');
    expect(await bankRowsByName(PLAN_BANK_ONE)).toHaveLength(1);

    const secondRun = await approveWrite(secondSpec, null);
    expect(toolOutput(secondRun.second.chunks)).toEqual({
      type: 'error',
      error: 'USAGE_LIMIT_EXCEEDED',
    });
    expect(await bankRowsByName(PLAN_BANK_TWO)).toEqual([]);
  });

  it('enforces the question count plan limit with no question written', async () => {
    const spec = fixtures.find((entry) => entry.key === 'Q-2000:plan-questions-over');
    if (!spec) throw new Error('missing plan questions fixture');
    await mockSignedInUser({
      email: planStudentB.email,
      password: planStudentB.user.password,
    });
    const beforeRows = await questionRowsInBank(planBankBId);

    const { second } = await approveWrite(spec, null);

    expect(toolOutput(second.chunks)).toEqual({
      type: 'error',
      error: 'USAGE_LIMIT_EXCEEDED',
    });
    expect(await questionRowsInBank(planBankBId)).toEqual(beforeRows);
  });
});
