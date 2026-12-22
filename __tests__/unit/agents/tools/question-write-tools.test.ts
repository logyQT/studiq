import { AccountType, type RequestContext } from '@studiq/authz';
import { systemPrompt } from '@studiq/server/agents/system';
import { addQuestionsTool } from '@studiq/server/agents/tools/write/add-questions.tool';
import { createQuestionBankTool } from '@studiq/server/agents/tools/write/create-question-bank.tool';
import { deleteQuestionBankTool } from '@studiq/server/agents/tools/write/delete-question-bank.tool';
import { deleteQuestionsTool } from '@studiq/server/agents/tools/write/delete-questions.tool';
import { moveQuestionTool } from '@studiq/server/agents/tools/write/move-question.tool';
import { updateQuestionBankTool } from '@studiq/server/agents/tools/write/update-question-bank.tool';
import { updateQuestionTool } from '@studiq/server/agents/tools/write/update-question.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { AppError } from '@studiq/server/lib/errors';
import {
  ANSWERS_FIELD_DESCRIPTION,
  EXPLANATION_FIELD_DESCRIPTION,
  MODEL_ANSWER_FIELD_DESCRIPTION,
  QUESTION_TYPES_LIST,
  QUESTION_WRITE_AUTHORING_RULES,
} from '@studiq/server/lib/question-types';
import { isRecord } from '@studiq/server/lib/record';
import { asSchema, type ToolExecutionOptions } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fixtureExplanation } from '#test/helpers/question-text';

type BankWriteBody = {
  name?: string;
  description?: string;
  visibility?: string;
  groupIds?: string[];
  questionIds?: string[];
};

const mocks = vi.hoisted(() => ({
  bankCreate: vi.fn<(body: BankWriteBody, ctx: RequestContext) => Promise<unknown>>(),
  bankUpdate: vi.fn(),
  bankDelete: vi.fn(),
  transferImport: vi.fn(),
  questionUpdate: vi.fn<(id: string, body: unknown, ctx: RequestContext) => Promise<unknown>>(),
  questionBatchDelete: vi.fn(),
  enqueueTrace: vi.fn(),
}));

vi.mock('@studiq/server/controllers/question-bank.controller', () => ({
  questionBankController: {
    create: mocks.bankCreate,
    update: mocks.bankUpdate,
    delete: mocks.bankDelete,
  },
}));
vi.mock('@studiq/server/controllers/question-transfer.controller', () => ({
  questionTransferController: { importQuestions: mocks.transferImport },
}));
vi.mock('@studiq/server/controllers/question.controller', () => ({
  questionController: {
    update: mocks.questionUpdate,
    batchDelete: mocks.questionBatchDelete,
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

function ok(data: unknown, statusCode = 200) {
  return { success: true, statusCode, data };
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

async function acceptsToolInput(
  schema: Parameters<typeof asSchema>[0],
  value: unknown,
): Promise<boolean> {
  const validate = asSchema(schema).validate;
  if (!validate) throw new Error('the tool input schema has no validate function');
  return (await validate(value)).success;
}

const BANK_ID = '00000000-0000-4000-8000-000000000011';
const BANK_ID_2 = '00000000-0000-4000-8000-000000000012';
const QUESTION_ID = '00000000-0000-4000-8000-000000000021';
const QUESTION_ID_2 = '00000000-0000-4000-8000-000000000022';

const bankRow = {
  id: BANK_ID,
  name: 'Biology',
  description: 'Cells and plants',
  question_count: 2,
  visibility: 'personal',
};

const updatedQuestionRow = {
  id: QUESTION_ID,
  type: 'mcq',
  content: 'Updated content',
  bank_id: BANK_ID,
  explanation: 'SECRET EXPLANATION',
  model_answer: 'SECRET MODEL ANSWER',
  question_answers: [{ id: 'a-1', content: 'SECRET ANSWER', is_correct: true, order_index: 0 }],
};

const allTools = [
  createQuestionBankTool,
  updateQuestionBankTool,
  deleteQuestionBankTool,
  addQuestionsTool,
  updateQuestionTool,
  moveQuestionTool,
  deleteQuestionsTool,
];

function mcqQuestion(content = 'q-1') {
  return {
    type: 'mcq' as const,
    content: `Question ${content}`,
    explanation: fixtureExplanation(content),
    answers: [
      { content: 'Answer one', isCorrect: true },
      { content: 'Answer two', isCorrect: false },
    ],
  };
}

function openQuestion(content = 'q-1') {
  return {
    type: 'open' as const,
    content: `Question ${content}`,
    modelAnswer: 'A short model answer',
    answers: [],
  };
}

function questionIds(count: number) {
  return Array.from(
    { length: count },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bankCreate.mockResolvedValue(ok(bankRow, 201));
  mocks.bankUpdate.mockResolvedValue(ok(bankRow));
  mocks.bankDelete.mockResolvedValue(ok({ success: true }));
  mocks.transferImport.mockResolvedValue(ok({ imported: 2 }, 201));
  mocks.questionUpdate.mockResolvedValue(ok(updatedQuestionRow));
  mocks.questionBatchDelete.mockResolvedValue(ok({ done: [QUESTION_ID], skipped: [] }));
});

describe('question write tool approval flags', () => {
  it('flags every question write tool as needing approval', () => {
    for (const tool of allTools) {
      expect(tool.needsApproval).toBe(true);
    }
  });
});

describe('create_question_bank', () => {
  it('validates bank name and description bounds at the input schema', async () => {
    expect(await acceptsToolInput(createQuestionBankTool.inputSchema, { name: 'A' })).toBe(true);
    expect(
      await acceptsToolInput(createQuestionBankTool.inputSchema, { name: 'a'.repeat(128) }),
    ).toBe(true);
    expect(
      await acceptsToolInput(createQuestionBankTool.inputSchema, { name: 'a'.repeat(129) }),
    ).toBe(false);
    expect(
      await acceptsToolInput(createQuestionBankTool.inputSchema, {
        name: 'Bank',
        description: 'a'.repeat(255),
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(createQuestionBankTool.inputSchema, {
        name: 'Bank',
        description: 'a'.repeat(256),
      }),
    ).toBe(false);
  });

  it('creates a personal bank through the bank controller with the stored context', async () => {
    const result = await withContext(contextA, () =>
      createQuestionBankTool.execute({ name: 'Biology', description: 'Cells and plants' }, options),
    );

    expect(mocks.bankCreate).toHaveBeenCalledWith(
      { name: 'Biology', description: 'Cells and plants' },
      contextA,
    );
    const body = mocks.bankCreate.mock.calls[0]?.[0];
    expect(body).not.toHaveProperty('visibility');
    expect(body).not.toHaveProperty('groupIds');
    expect(body).not.toHaveProperty('questionIds');
    expect(result).toEqual({
      type: 'question_bank_created',
      bank: {
        id: BANK_ID,
        name: 'Biology',
        description: 'Cells and plants',
        questionCount: 2,
        visibility: 'personal',
      },
    });
    expect(JSON.stringify(mocks.enqueueTrace.mock.calls)).toContain('"hasDescription":true');
  });

  it('omits description when the caller gives none', async () => {
    await withContext(contextA, () => createQuestionBankTool.execute({ name: 'Biology' }, options));

    expect(mocks.bankCreate).toHaveBeenCalledWith({ name: 'Biology' }, contextA);
    expect(JSON.stringify(mocks.enqueueTrace.mock.calls)).toContain('"hasDescription":false');
  });
});

describe('update_question_bank', () => {
  it('requires at least one field at the input schema', async () => {
    expect(await acceptsToolInput(updateQuestionBankTool.inputSchema, { bankId: BANK_ID })).toBe(
      false,
    );
    expect(
      await acceptsToolInput(updateQuestionBankTool.inputSchema, {
        bankId: BANK_ID,
        name: 'Biology',
      }),
    ).toBe(true);
  });

  it('updates only the given fields', async () => {
    const result = await withContext(contextA, () =>
      updateQuestionBankTool.execute({ bankId: BANK_ID, name: ' Updated ' }, options),
    );

    expect(mocks.bankUpdate).toHaveBeenCalledWith(BANK_ID, { name: ' Updated ' }, contextA);
    expect(result).toMatchObject({ type: 'question_bank_updated', bank: { id: BANK_ID } });
  });

  it('accepts a description-only update', async () => {
    await withContext(contextA, () =>
      updateQuestionBankTool.execute({ bankId: BANK_ID, description: 'New description' }, options),
    );

    expect(mocks.bankUpdate).toHaveBeenCalledWith(
      BANK_ID,
      { description: 'New description' },
      contextA,
    );
  });

  it('rejects an empty bank update without calling the controller', async () => {
    const result = await withContext(contextA, () =>
      updateQuestionBankTool.execute({ bankId: BANK_ID }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.bankUpdate).not.toHaveBeenCalled();
  });
});

describe('delete_question_bank', () => {
  it('calls only the bank delete controller with the stored context', async () => {
    const result = await withContext(contextA, () =>
      deleteQuestionBankTool.execute({ bankId: BANK_ID }, options),
    );

    expect(mocks.bankDelete).toHaveBeenCalledWith(BANK_ID, contextA);
    expect(result).toEqual({ type: 'question_bank_deleted', bankId: BANK_ID });
  });
});

describe('add_questions', () => {
  it('accepts 1 to 30 questions at the input schema', async () => {
    expect(
      await acceptsToolInput(addQuestionsTool.inputSchema, {
        bankId: BANK_ID,
        questions: [mcqQuestion('q-1')],
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(addQuestionsTool.inputSchema, {
        bankId: BANK_ID,
        questions: Array.from({ length: 30 }, (_, index) => mcqQuestion(`q-${index}`)),
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(addQuestionsTool.inputSchema, {
        bankId: BANK_ID,
        questions: Array.from({ length: 31 }, (_, index) => mcqQuestion(`q-${index}`)),
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(addQuestionsTool.inputSchema, {
        bankId: BANK_ID,
        questions: [],
      }),
    ).toBe(false);
  });

  it('applies the authoring rules to each question at the input schema', async () => {
    const valid = mcqQuestion('valid');
    const cases: Array<{ label: string; question: unknown; accepted: boolean }> = [
      {
        label: 'mcq with one option',
        question: { ...valid, answers: [{ content: 'Only', isCorrect: true }] },
        accepted: false,
      },
      {
        label: 'mcq with no correct option',
        question: {
          ...valid,
          answers: [
            { content: 'One', isCorrect: false },
            { content: 'Two', isCorrect: false },
          ],
        },
        accepted: false,
      },
      {
        label: 'true_false with three options',
        question: {
          ...valid,
          type: 'true_false',
          answers: [
            { content: 'One', isCorrect: true },
            { content: 'Two', isCorrect: false },
            { content: 'Three', isCorrect: false },
          ],
        },
        accepted: false,
      },
      {
        label: 'true_false with two correct options',
        question: {
          ...valid,
          type: 'true_false',
          answers: [
            { content: 'One', isCorrect: true },
            { content: 'Two', isCorrect: true },
          ],
        },
        accepted: false,
      },
      {
        label: 'open with options',
        question: { ...openQuestion('open'), answers: [{ content: 'One', isCorrect: true }] },
        accepted: false,
      },
      {
        label: 'open with no model answer',
        question: { type: 'open', content: 'Open', answers: [] },
        accepted: false,
      },
      {
        label: 'mcq with no explanation',
        question: { ...valid, explanation: undefined },
        accepted: false,
      },
      {
        label: 'mcq with a short explanation',
        question: { ...valid, explanation: 'Too short' },
        accepted: false,
      },
      {
        label: 'mcq whose explanation names an option',
        question: {
          ...valid,
          explanation:
            'To wyjaśnienie wskazuje opcję B i nie opisuje rozumowania, które powinno być w nim zawarte przez autora pytania.',
        },
        accepted: false,
      },
      {
        label: 'mcq whose explanation quotes an option',
        question: {
          ...valid,
          answers: [
            { content: 'Fotosynteza zachodzi w chloroplastach', isCorrect: true },
            { content: 'Oddychanie komórkowe', isCorrect: false },
          ],
          explanation: `${fixtureExplanation('quote')} Fotosynteza zachodzi w chloroplastach.`,
        },
        accepted: false,
      },
    ];
    for (const entry of cases) {
      const accepted = await acceptsToolInput(addQuestionsTool.inputSchema, {
        bankId: BANK_ID,
        questions: [entry.question],
      });
      expect(accepted, entry.label).toBe(entry.accepted);
    }
  });

  it('adds questions through importQuestions with the stored context', async () => {
    const questions = [mcqQuestion('q-1'), openQuestion('q-2')];
    const result = await withContext(contextA, () =>
      addQuestionsTool.execute({ bankId: BANK_ID, questions }, options),
    );

    expect(mocks.transferImport).toHaveBeenCalledWith(BANK_ID, { questions }, contextA);
    expect(result).toEqual({ type: 'questions_added', bankId: BANK_ID, added: 2 });
  });

  it('refuses an add batch of 31 questions before any controller call', async () => {
    const questions = Array.from({ length: 31 }, (_, index) => mcqQuestion(`q-${index}`));
    const result = await withContext(contextA, () =>
      addQuestionsTool.execute({ bankId: BANK_ID, questions }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.transferImport).not.toHaveBeenCalled();
  });

  it('refuses zero questions before any controller call', async () => {
    const result = await withContext(contextA, () =>
      addQuestionsTool.execute({ bankId: BANK_ID, questions: [] }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.transferImport).not.toHaveBeenCalled();
  });
});

describe('update_question', () => {
  const validAnswers = [
    { content: 'Option one', isCorrect: true },
    { content: 'Option two', isCorrect: false },
  ];

  it('requires at least one field at the input schema', async () => {
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, { questionId: QUESTION_ID }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        content: 'New content',
      }),
    ).toBe(true);
  });

  it('refuses an update with type but no answers', async () => {
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'mcq',
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        answers: validAnswers,
      }),
    ).toBe(false);
  });

  it('refuses a bad option count on update', async () => {
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'mcq',
        answers: [{ content: 'Only', isCorrect: true }],
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'true_false',
        answers: validAnswers,
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'open',
        answers: validAnswers,
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'mcq',
        answers: validAnswers,
      }),
    ).toBe(true);
  });

  it('enforces content and artefact bounds at the input schema', async () => {
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        content: 'a'.repeat(255),
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        content: 'a'.repeat(256),
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        explanation: 'a'.repeat(2040),
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        explanation: 'a'.repeat(2041),
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        modelAnswer: 'a'.repeat(2040),
      }),
    ).toBe(true);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        modelAnswer: 'a'.repeat(2041),
      }),
    ).toBe(false);
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'mcq',
        answers: Array.from({ length: 11 }, (_, index) => ({
          content: `Option ${index}`,
          isCorrect: index === 0,
        })),
      }),
    ).toBe(false);
  });

  it('updates one question, maps answer orderIndex by position and returns no answer key', async () => {
    const result = await withContext(contextA, () =>
      updateQuestionTool.execute(
        {
          questionId: QUESTION_ID,
          type: 'mcq',
          content: 'Updated content',
          answers: validAnswers,
          explanation: fixtureExplanation('updated'),
          modelAnswer: 'A model answer',
        },
        options,
      ),
    );

    expect(mocks.questionUpdate).toHaveBeenCalledWith(
      QUESTION_ID,
      {
        type: 'mcq',
        content: 'Updated content',
        answers: [
          { content: 'Option one', isCorrect: true, orderIndex: 0 },
          { content: 'Option two', isCorrect: false, orderIndex: 1 },
        ],
        explanation: fixtureExplanation('updated'),
        modelAnswer: 'A model answer',
      },
      contextA,
    );
    expect(result).toEqual({
      type: 'question_updated',
      questionId: QUESTION_ID,
      questionType: 'mcq',
      content: 'Updated content',
      bankId: BANK_ID,
    });
  });

  it('accepts a valid spelling update and sends it through the controller', async () => {
    const spellingAnswers = [
      { content: 'house', isCorrect: true },
      { content: 'home', isCorrect: true },
    ];
    expect(
      await acceptsToolInput(updateQuestionTool.inputSchema, {
        questionId: QUESTION_ID,
        type: 'spelling',
        answers: spellingAnswers,
      }),
    ).toBe(true);

    const explanation = 'Optional feedback shown after the learner answer is checked.';
    const result = await withContext(contextA, () =>
      updateQuestionTool.execute(
        {
          questionId: QUESTION_ID,
          type: 'spelling',
          answers: spellingAnswers,
          explanation,
        },
        options,
      ),
    );

    expect(mocks.questionUpdate).toHaveBeenCalledWith(
      QUESTION_ID,
      {
        type: 'spelling',
        answers: [
          { content: 'house', isCorrect: true, orderIndex: 0 },
          { content: 'home', isCorrect: true, orderIndex: 1 },
        ],
        explanation,
      },
      contextA,
    );
    expect(result).toMatchObject({ type: 'question_updated', questionId: QUESTION_ID });
  });

  it('refuses an invalid spelling update before any controller call', async () => {
    const cases = [
      { label: 'no accepted spellings', answers: [] },
      {
        label: 'a non-correct spelling',
        answers: [
          { content: 'house', isCorrect: true },
          { content: 'hous', isCorrect: false },
        ],
      },
    ];
    for (const entry of cases) {
      const input = { questionId: QUESTION_ID, type: 'spelling' as const, answers: entry.answers };
      expect(await acceptsToolInput(updateQuestionTool.inputSchema, input), entry.label).toBe(
        false,
      );
      const result = await withContext(contextA, () => updateQuestionTool.execute(input, options));
      expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY'), entry.label).toBe(true);
    }
    expect(mocks.questionUpdate).not.toHaveBeenCalled();
  });

  it('never returns the answer key fields from update_question', async () => {
    const result = await withContext(contextA, () =>
      updateQuestionTool.execute({ questionId: QUESTION_ID, content: 'Updated content' }, options),
    );

    expect(result).toEqual({
      type: 'question_updated',
      questionId: QUESTION_ID,
      questionType: 'mcq',
      content: 'Updated content',
      bankId: BANK_ID,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SECRET');
    expect(serialized).not.toContain('explanation');
    expect(serialized).not.toContain('modelAnswer');
    expect(serialized).not.toContain('isCorrect');
    expect(serialized).not.toContain('is_correct');
  });

  it('applies an explanation-only update', async () => {
    const explanation = fixtureExplanation('explanation-only');
    const result = await withContext(contextA, () =>
      updateQuestionTool.execute({ questionId: QUESTION_ID, explanation }, options),
    );

    expect(mocks.questionUpdate).toHaveBeenCalledWith(QUESTION_ID, { explanation }, contextA);
    expect(result).toMatchObject({ type: 'question_updated', questionId: QUESTION_ID });
  });

  it('rejects an empty update without calling the controller', async () => {
    const result = await withContext(contextA, () =>
      updateQuestionTool.execute({ questionId: QUESTION_ID }, options),
    );

    expect(isErrorResult(result, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.questionUpdate).not.toHaveBeenCalled();
  });
});

describe('move_question', () => {
  it('moves one question through the update path with the stored context', async () => {
    const result = await withContext(contextA, () =>
      moveQuestionTool.execute({ questionId: QUESTION_ID, targetBankId: BANK_ID_2 }, options),
    );

    expect(mocks.questionUpdate).toHaveBeenCalledWith(QUESTION_ID, { bankId: BANK_ID_2 }, contextA);
    expect(result).toEqual({
      type: 'question_moved',
      questionId: QUESTION_ID,
      targetBankId: BANK_ID_2,
    });
  });
});

describe('delete_questions', () => {
  it('accepts 1 to 50 question IDs at the input schema', async () => {
    expect(
      await acceptsToolInput(deleteQuestionsTool.inputSchema, { questionIds: [QUESTION_ID] }),
    ).toBe(true);
    expect(
      await acceptsToolInput(deleteQuestionsTool.inputSchema, { questionIds: questionIds(50) }),
    ).toBe(true);
    expect(
      await acceptsToolInput(deleteQuestionsTool.inputSchema, { questionIds: questionIds(51) }),
    ).toBe(false);
    expect(await acceptsToolInput(deleteQuestionsTool.inputSchema, { questionIds: [] })).toBe(
      false,
    );
  });

  it('deletes questions through batchDelete with the stored context', async () => {
    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    );

    expect(mocks.questionBatchDelete).toHaveBeenCalledWith({ ids: [QUESTION_ID] }, contextA);
    expect(result).toEqual({ type: 'questions_deleted', deleted: 1, skipped: [] });
  });

  it('reports the deleted count and the skipped entries of a partial batch', async () => {
    mocks.questionBatchDelete.mockResolvedValue(
      ok({
        done: [QUESTION_ID],
        skipped: [{ id: QUESTION_ID_2, reason: 'NOT_FOUND' }],
      }),
    );

    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID, QUESTION_ID_2] }, options),
    );

    expect(result).toEqual({
      type: 'questions_deleted',
      deleted: 1,
      skipped: [{ id: QUESTION_ID_2, reason: 'NOT_FOUND' }],
    });
  });

  it('answers FORBIDDEN when the batch deleted no question', async () => {
    mocks.questionBatchDelete.mockResolvedValue(
      ok({
        done: [],
        skipped: [{ id: QUESTION_ID, reason: 'FORBIDDEN' }],
      }),
    );

    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    );

    expect(isErrorResult(result, 'FORBIDDEN')).toBe(true);
  });

  it('does not invent a reason for an unknown skipped reason', async () => {
    mocks.questionBatchDelete.mockResolvedValue(
      ok({
        done: [],
        skipped: [{ id: QUESTION_ID, reason: 'SOMETHING_ELSE' }],
      }),
    );

    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
    expect(JSON.stringify(result)).not.toContain('FORBIDDEN');
  });

  it('answers INTERNAL_SERVER and traces the failure for a malformed skipped entry', async () => {
    mocks.questionBatchDelete.mockResolvedValue(ok({ done: [], skipped: [null] }));

    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
    const traced = JSON.stringify(mocks.enqueueTrace.mock.calls);
    expect(traced).toContain('tool_result');
    expect(traced).toContain('INTERNAL_SERVER');
  });

  it.each([
    ['a non-record batch result', null],
    ['a non-array done list', { done: 'not-an-array', skipped: [] }],
    ['a non-array skipped list', { done: [], skipped: 42 }],
    ['an empty batch result', { done: [], skipped: [] }],
  ])('answers INTERNAL_SERVER and traces the failure for %s', async (_label, data) => {
    mocks.questionBatchDelete.mockResolvedValue(ok(data));

    const result = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
    const traced = JSON.stringify(mocks.enqueueTrace.mock.calls);
    expect(traced).toContain('tool_result');
    expect(traced).toContain('INTERNAL_SERVER');
  });

  it('refuses zero and 51 question IDs before any controller call', async () => {
    const empty = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: [] }, options),
    );
    const overCap = await withContext(contextA, () =>
      deleteQuestionsTool.execute({ questionIds: questionIds(51) }, options),
    );

    expect(isErrorResult(empty, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(isErrorResult(overCap, 'UNPROCESSABLE_ENTITY')).toBe(true);
    expect(mocks.questionBatchDelete).not.toHaveBeenCalled();
  });
});

describe('question write tool error mapping', () => {
  it.each(['FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'UNPROCESSABLE_ENTITY', 'USAGE_LIMIT_EXCEEDED'])(
    'keeps the controller failure code %s',
    async (code) => {
      mocks.bankCreate.mockResolvedValueOnce(failure(code, 403));

      const result = await withContext(contextA, () =>
        createQuestionBankTool.execute({ name: 'Biology' }, options),
      );

      expect(isErrorResult(result, code)).toBe(true);
    },
  );

  it('maps a thrown AppError to its code', async () => {
    mocks.bankCreate.mockRejectedValueOnce(new AppError('USAGE_LIMIT_EXCEEDED'));

    const result = await withContext(contextA, () =>
      createQuestionBankTool.execute({ name: 'Biology' }, options),
    );

    expect(result).toEqual({ type: 'error', error: 'USAGE_LIMIT_EXCEEDED' });
  });

  it('maps an unexpected throw to INTERNAL_SERVER without leaking its message', async () => {
    mocks.bankCreate.mockRejectedValueOnce(new Error('connection refused to 10.0.0.5'));

    const result = await withContext(contextA, () =>
      createQuestionBankTool.execute({ name: 'Biology' }, options),
    );

    expect(result).toEqual({ type: 'error', error: 'INTERNAL_SERVER' });
    expect(JSON.stringify(result)).not.toContain('10.0.0.5');
  });

  it('answers INTERNAL_SERVER when the controller returns an unexpected shape', async () => {
    mocks.bankCreate.mockResolvedValueOnce(ok({ not: 'a bank' }));

    const result = await withContext(contextA, () =>
      createQuestionBankTool.execute({ name: 'Biology' }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
  });

  it('answers INTERNAL_SERVER when update_question returns a non-record response', async () => {
    const nonRecord = Object.assign(() => {}, {
      type: 'mcq',
      content: 'Updated content',
      bank_id: BANK_ID,
    });
    mocks.questionUpdate.mockResolvedValueOnce(ok(nonRecord));

    const result = await withContext(contextA, () =>
      updateQuestionTool.execute({ questionId: QUESTION_ID, content: 'New' }, options),
    );

    expect(isErrorResult(result, 'INTERNAL_SERVER')).toBe(true);
  });
});

describe('question write tool caller identity', () => {
  it('refuses every question write tool without a request context', async () => {
    const results = [
      await createQuestionBankTool.execute({ name: 'Biology' }, options),
      await updateQuestionBankTool.execute({ bankId: BANK_ID, name: 'Biology' }, options),
      await deleteQuestionBankTool.execute({ bankId: BANK_ID }, options),
      await addQuestionsTool.execute({ bankId: BANK_ID, questions: [mcqQuestion()] }, options),
      await updateQuestionTool.execute({ questionId: QUESTION_ID, content: 'New' }, options),
      await moveQuestionTool.execute({ questionId: QUESTION_ID, targetBankId: BANK_ID_2 }, options),
      await deleteQuestionsTool.execute({ questionIds: [QUESTION_ID] }, options),
    ];

    for (const result of results) expect(isErrorResult(result, 'UNAUTHORIZED')).toBe(true);
    for (const mock of [
      mocks.bankCreate,
      mocks.bankUpdate,
      mocks.bankDelete,
      mocks.transferImport,
      mocks.questionUpdate,
      mocks.questionBatchDelete,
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
      await createQuestionBankTool.execute({ name: 'Biology', ...spoofed }, options);
      await updateQuestionBankTool.execute(
        { bankId: BANK_ID, name: 'Biology', ...spoofed },
        options,
      );
      await deleteQuestionBankTool.execute({ bankId: BANK_ID, ...spoofed }, options);
      await addQuestionsTool.execute(
        { bankId: BANK_ID, questions: [mcqQuestion()], ...spoofed },
        options,
      );
      await updateQuestionTool.execute(
        { questionId: QUESTION_ID, content: 'New', ...spoofed },
        options,
      );
      await moveQuestionTool.execute(
        { questionId: QUESTION_ID, targetBankId: BANK_ID_2, ...spoofed },
        options,
      );
      await deleteQuestionsTool.execute({ questionIds: [QUESTION_ID], ...spoofed }, options);
    });

    const calls = [
      mocks.bankCreate,
      mocks.bankUpdate,
      mocks.bankDelete,
      mocks.transferImport,
      mocks.questionUpdate,
      mocks.questionBatchDelete,
    ];
    for (const mock of calls) {
      expect(mock).toHaveBeenCalled();
      expect(mock.mock.calls.every((call) => call.includes(contextA))).toBe(true);
      expect(mock.mock.calls.some((call) => call.includes(contextB))).toBe(false);
    }
    const createBody = mocks.bankCreate.mock.calls[0]?.[0];
    expect(createBody).not.toHaveProperty('userId');
    expect(createBody).not.toHaveProperty('activeOrgId');
    expect(createBody).not.toHaveProperty('accountType');
    expect(createBody).not.toHaveProperty('orgId');
    const updateBody = mocks.questionUpdate.mock.calls[0]?.[1];
    expect(updateBody).not.toHaveProperty('userId');
    expect(updateBody).not.toHaveProperty('activeOrgId');
  });
});

describe('question write tool traces and prompt', () => {
  it('keeps question text, answer text, explanations and names out of traces', async () => {
    const name = 'SECRET BANK NAME';
    const description = 'SECRET BANK DESCRIPTION';
    const content = 'SECRET QUESTION CONTENT';
    const answer = 'SECRET ANSWER CONTENT';
    const explanation = fixtureExplanation('SECRET EXPLANATION');
    const modelAnswer = 'SECRET MODEL ANSWER';

    await withContext(contextA, async () => {
      await createQuestionBankTool.execute({ name, description }, options);
      await updateQuestionBankTool.execute({ bankId: BANK_ID, name, description }, options);
      await addQuestionsTool.execute(
        {
          bankId: BANK_ID,
          questions: [
            {
              type: 'mcq',
              content,
              explanation,
              answers: [
                { content: answer, isCorrect: true },
                { content: 'Another option here', isCorrect: false },
              ],
            },
          ],
        },
        options,
      );
      await updateQuestionTool.execute(
        {
          questionId: QUESTION_ID,
          type: 'open',
          content,
          answers: [],
          explanation,
          modelAnswer,
        },
        options,
      );
    });

    const traced = JSON.stringify(mocks.enqueueTrace.mock.calls);
    expect(traced).not.toContain(name);
    expect(traced).not.toContain(description);
    expect(traced).not.toContain(content);
    expect(traced).not.toContain(answer);
    expect(traced).not.toContain(explanation);
    expect(traced).not.toContain(modelAnswer);
  });

  it('tells the model about the question writes, approval, caps, error codes and key boundary', () => {
    expect(addQuestionsTool.description).toContain('Add 1-30 questions');
    expect(updateQuestionTool.description).toContain('Question types:');
    expect(systemPrompt).toContain('To change existing question banks or questions');
    expect(systemPrompt).toContain('create_question_bank for a new personal bank');
    expect(systemPrompt).toContain('add_questions for 1-30 questions');
    expect(systemPrompt).toContain('delete_questions for 1-50 questions');
    expect(systemPrompt).toContain(
      'One add_questions call handles 1-30 questions and one delete_questions call handles 1-50 questions',
    );
    expect(systemPrompt).toContain('CONFLICT');
    expect(systemPrompt).toContain('published assessment');
    expect(systemPrompt).toContain('Write results never include the answer key');
    expect(systemPrompt).toContain('Deleting a question bank also deletes every question in it');
    expect(systemPrompt).toContain('give type and answers together');
  });

  it('derives the tool descriptions and system prompt from the shared question type contract', () => {
    expect(addQuestionsTool.description).toContain(QUESTION_TYPES_LIST);
    expect(addQuestionsTool.description).toContain(ANSWERS_FIELD_DESCRIPTION);
    expect(addQuestionsTool.description).toContain(EXPLANATION_FIELD_DESCRIPTION);
    expect(addQuestionsTool.description).toContain(MODEL_ANSWER_FIELD_DESCRIPTION);
    expect(addQuestionsTool.description).toContain('spelling');
    expect(updateQuestionTool.description).toContain(QUESTION_TYPES_LIST);
    expect(updateQuestionTool.description).toContain(ANSWERS_FIELD_DESCRIPTION);
    expect(updateQuestionTool.description).toContain(EXPLANATION_FIELD_DESCRIPTION);
    expect(updateQuestionTool.description).toContain(MODEL_ANSWER_FIELD_DESCRIPTION);
    expect(updateQuestionTool.description).toContain('spelling');
    const questionWriteSection = systemPrompt.slice(
      systemPrompt.indexOf('To change existing question banks or questions:'),
    );
    expect(questionWriteSection).toContain(
      `The question authoring rules apply to every write: ${QUESTION_WRITE_AUTHORING_RULES}`,
    );
    expect(questionWriteSection).toContain('spelling (one or more accepted spellings');
    expect(questionWriteSection).toContain('For spelling, an explanation is optional feedback.');
  });
});
