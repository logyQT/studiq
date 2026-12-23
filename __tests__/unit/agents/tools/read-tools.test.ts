import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AccountType, type RequestContext } from '@studiq/authz';
import { systemPrompt } from '@studiq/server/agents/system';
import { getDeckTool } from '@studiq/server/agents/tools/read/get-deck.tool';
import { getFlashcardTool } from '@studiq/server/agents/tools/read/get-flashcard.tool';
import { getQuestionTool } from '@studiq/server/agents/tools/read/get-question.tool';
import { listDecksTool } from '@studiq/server/agents/tools/read/list-decks.tool';
import { listFlashcardsTool } from '@studiq/server/agents/tools/read/list-flashcards.tool';
import { listQuestionBanksTool } from '@studiq/server/agents/tools/read/list-question-banks.tool';
import { listQuestionsTool } from '@studiq/server/agents/tools/read/list-questions.tool';
import { revealQuestionTool } from '@studiq/server/agents/tools/read/reveal-question.tool';
import { questionSummary } from '@studiq/server/agents/tools/read/shared';
import { type ToolExecutionOptions } from 'ai';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { AppError } from '@studiq/server/lib/errors';
import { isRecord } from '@studiq/server/lib/record';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deckList: vi.fn(),
  deckGetById: vi.fn(),
  flashcardList: vi.fn(),
  flashcardGetById: vi.fn(),
  topicGetById: vi.fn(),
  bankList: vi.fn(),
  bankGetById: vi.fn(),
  questionList: vi.fn(),
  questionGetById: vi.fn(),
  studyReveal: vi.fn(),
  enqueueTrace: vi.fn(),
}));

vi.mock('@studiq/server/controllers/flashcard-deck.controller', () => ({
  flashcardDeckController: {
    list: mocks.deckList,
    getById: mocks.deckGetById,
  },
}));
vi.mock('@studiq/server/controllers/flashcard.controller', () => ({
  flashcardController: {
    list: mocks.flashcardList,
    getById: mocks.flashcardGetById,
  },
}));
vi.mock('@studiq/server/controllers/topic.controller', () => ({
  topicController: { getById: mocks.topicGetById },
}));
vi.mock('@studiq/server/controllers/question-bank.controller', () => ({
  questionBankController: {
    list: mocks.bankList,
    getById: mocks.bankGetById,
  },
}));
vi.mock('@studiq/server/controllers/question.controller', () => ({
  questionController: {
    list: mocks.questionList,
    getById: mocks.questionGetById,
    studyReveal: mocks.studyReveal,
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

const deckRow = {
  id: 'deck-1',
  name: 'Biology',
  description: 'Cells and plants',
  flashcard_count: 4,
  visibility: 'group',
};

const cardRow = {
  id: 'card-1',
  front: 'What is a cell?',
  back: 'The basic unit of life',
  deck_id: 'deck-1',
  flashcard_topic_assignments: [{ topic_id: 'topic-1' }],
};

const bankRow = {
  id: 'bank-1',
  name: 'Biology bank',
  description: 'Exam questions',
  question_count: 3,
  visibility: 'personal',
};

const learnerQuestionRow = {
  id: 'q-1',
  type: 'mcq',
  content: 'Which organelle makes ATP?',
  bank_id: 'bank-1',
  question_answers: [
    { id: 'opt-1', content: 'Mitochondrion', order_index: 0 },
    { id: 'opt-2', content: 'Nucleus', order_index: 1 },
  ],
  topics: [{ id: 'topic-1', name: 'Cells' }],
};

const staffQuestionRow = {
  ...learnerQuestionRow,
  explanation: 'Mitochondria produce ATP through respiration.',
  model_answer: null,
  question_answers: [
    { id: 'opt-1', content: 'Mitochondrion', order_index: 0, is_correct: true },
    { id: 'opt-2', content: 'Nucleus', order_index: 1, is_correct: false },
  ],
};

const revealData = {
  type: 'mcq',
  explanation: 'Mitochondria produce ATP through respiration.',
  modelAnswer: null,
  correctOptionIds: ['opt-1'],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.topicGetById.mockResolvedValue(ok({ id: 'topic-1', name: 'Cells' }));
  mocks.deckGetById.mockResolvedValue(ok(deckRow));
  mocks.bankGetById.mockResolvedValue(ok(bankRow));
});

describe('list_decks', () => {
  it('passes the query, cursor and page size to the deck controller with the stored context', async () => {
    mocks.deckList.mockResolvedValue(
      ok({ items: [deckRow], hasMore: false, nextCursor: null, total: 1 }),
    );

    const result = await withContext(contextA, () =>
      listDecksTool.execute({ query: 'bio', cursor: 'cursor-1' }, options),
    );

    expect(mocks.deckList).toHaveBeenCalledWith(
      { q: 'bio', cursor: 'cursor-1', limit: 20 },
      contextA,
    );
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'tool_call',
        label: 'list_decks start',
        data: { hasQuery: true, hasCursor: true },
      }),
    );
    expect(result).toEqual({
      type: 'deck_list',
      decks: [
        {
          id: 'deck-1',
          name: 'Biology',
          description: 'Cells and plants',
          cardCount: 4,
          visibility: 'group',
        },
      ],
      hasMore: false,
      nextCursor: null,
      total: 1,
    });
  });

  it('keeps an empty deck description as empty text, not null', async () => {
    mocks.deckList.mockResolvedValue(
      ok({
        items: [{ ...deckRow, description: '' }],
        hasMore: false,
        nextCursor: null,
      }),
    );

    const result = await withContext(contextA, () => listDecksTool.execute({}, options));

    expect(result).toMatchObject({ decks: [{ id: 'deck-1', description: '' }] });
  });

  it('cuts a page to 20 rows and keeps hasMore true when the controller sends more', async () => {
    const items = Array.from({ length: 25 }, (_, index) => ({
      ...deckRow,
      id: `deck-${index}`,
      name: `Deck ${index}`,
    }));
    mocks.deckList.mockResolvedValue(ok({ items, hasMore: false, nextCursor: 'next', total: 25 }));

    const result = await withContext(contextA, () => listDecksTool.execute({}, options));

    expect(isRecord(result) && Array.isArray(result.decks) ? result.decks : []).toHaveLength(20);
    expect(result).toMatchObject({ hasMore: true, nextCursor: 'next' });
  });

  it('maps controller failures and thrown errors to the stated error shape', async () => {
    mocks.deckList.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(
        await withContext(contextA, () => listDecksTool.execute({}, options)),
        'FORBIDDEN',
      ),
    ).toBe(true);

    mocks.deckList.mockRejectedValueOnce(new AppError('BAD_REQUEST'));
    expect(
      isErrorResult(
        await withContext(contextA, () => listDecksTool.execute({}, options)),
        'BAD_REQUEST',
      ),
    ).toBe(true);

    mocks.deckList.mockRejectedValueOnce(
      new Error('duplicate key value violates unique constraint'),
    );
    expect(
      isErrorResult(
        await withContext(contextA, () => listDecksTool.execute({}, options)),
        'INTERNAL_SERVER',
      ),
    ).toBe(true);
  });

  it('refuses without a request context', async () => {
    expect(isErrorResult(await listDecksTool.execute({}, options), 'UNAUTHORIZED')).toBe(true);
    expect(mocks.deckList).not.toHaveBeenCalled();
  });
});

describe('get_deck', () => {
  it('reads one deck with the stored context', async () => {
    const result = await withContext(contextA, () =>
      getDeckTool.execute({ deckId: 'deck-1' }, options),
    );
    expect(mocks.deckGetById).toHaveBeenCalledWith('deck-1', contextA);
    expect(result).toMatchObject({
      type: 'deck',
      deck: { id: 'deck-1', name: 'Biology', cardCount: 4, visibility: 'group' },
    });
  });

  it('answers NOT_FOUND for an unreadable deck id', async () => {
    mocks.deckGetById.mockResolvedValue(failure('NOT_FOUND'));
    expect(
      isErrorResult(
        await withContext(contextA, () => getDeckTool.execute({ deckId: 'deck-2' }, options)),
        'NOT_FOUND',
      ),
    ).toBe(true);
  });
});

describe('list_flashcards', () => {
  it('forwards text, deck, topic and cursor filters and resolves deck and topic names', async () => {
    mocks.flashcardList.mockResolvedValue(
      ok({ items: [cardRow], hasMore: false, nextCursor: null }),
    );

    const result = await withContext(contextA, () =>
      listFlashcardsTool.execute(
        { query: 'cell', deckIds: ['deck-1'], topicIds: ['topic-1'], cursor: 'c-1' },
        options,
      ),
    );

    expect(mocks.flashcardList).toHaveBeenCalledWith(contextA, {
      q: 'cell',
      deckIds: ['deck-1'],
      topicIds: ['topic-1'],
      cursor: 'c-1',
      limit: 20,
    });
    expect(mocks.deckGetById).toHaveBeenCalledWith('deck-1', contextA);
    expect(mocks.topicGetById).toHaveBeenCalledWith('topic-1', contextA);
    expect(result).toMatchObject({
      type: 'flashcard_list',
      hasMore: false,
      nextCursor: null,
      flashcards: [
        {
          id: 'card-1',
          front: 'What is a cell?',
          back: 'The basic unit of life',
          deckId: 'deck-1',
          deckName: 'Biology',
          topics: [{ id: 'topic-1', name: 'Cells' }],
        },
      ],
    });
  });

  it('omits a deck name or topic name the caller cannot read', async () => {
    mocks.flashcardList.mockResolvedValue(
      ok({
        items: [
          {
            ...cardRow,
            flashcard_topic_assignments: [{ topic_id: 'topic-1' }, { topic_id: 'topic-private' }],
          },
        ],
        hasMore: false,
        nextCursor: null,
      }),
    );
    mocks.deckGetById.mockResolvedValue(failure('NOT_FOUND'));
    mocks.topicGetById.mockImplementation((id: string) =>
      Promise.resolve(id === 'topic-1' ? ok({ id, name: 'Cells' }) : failure('NOT_FOUND')),
    );

    const result = await withContext(contextA, () => listFlashcardsTool.execute({}, options));

    expect(result).toMatchObject({
      flashcards: [
        {
          id: 'card-1',
          deckId: 'deck-1',
          deckName: null,
          topics: [{ id: 'topic-1', name: 'Cells' }],
        },
      ],
    });
  });

  it('bounds the answer to 20 cards', async () => {
    const items = Array.from({ length: 24 }, (_, index) => ({
      ...cardRow,
      id: `card-${index}`,
      flashcard_topic_assignments: [],
    }));
    mocks.flashcardList.mockResolvedValue(ok({ items, hasMore: false, nextCursor: 'next' }));

    const result = await withContext(contextA, () => listFlashcardsTool.execute({}, options));

    expect(result).toMatchObject({ hasMore: true, nextCursor: 'next' });
    expect(
      isRecord(result) && Array.isArray(result.flashcards) ? result.flashcards : [],
    ).toHaveLength(20);
  });

  it('maps a refused listing to its error code', async () => {
    mocks.flashcardList.mockResolvedValue(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(
        await withContext(contextA, () => listFlashcardsTool.execute({}, options)),
        'FORBIDDEN',
      ),
    ).toBe(true);
  });
});

describe('get_flashcard', () => {
  it('reads one card with its readable deck and topics', async () => {
    mocks.flashcardGetById.mockResolvedValue(ok(cardRow));

    const result = await withContext(contextA, () =>
      getFlashcardTool.execute({ flashcardId: 'card-1' }, options),
    );

    expect(mocks.flashcardGetById).toHaveBeenCalledWith('card-1', contextA);
    expect(result).toMatchObject({
      type: 'flashcard',
      flashcard: {
        id: 'card-1',
        front: 'What is a cell?',
        back: 'The basic unit of life',
        deckId: 'deck-1',
        deckName: 'Biology',
        topics: [{ id: 'topic-1', name: 'Cells' }],
      },
    });
  });

  it('answers NOT_FOUND for a card the caller cannot read', async () => {
    mocks.flashcardGetById.mockResolvedValue(failure('NOT_FOUND'));
    expect(
      isErrorResult(
        await withContext(contextA, () =>
          getFlashcardTool.execute({ flashcardId: 'card-2' }, options),
        ),
        'NOT_FOUND',
      ),
    ).toBe(true);
    expect(mocks.deckGetById).not.toHaveBeenCalled();
  });
});

describe('list_question_banks', () => {
  it('passes the filter and page size and maps the bank summary', async () => {
    mocks.bankList.mockResolvedValue(
      ok({ items: [bankRow], hasMore: false, nextCursor: null, total: 1 }),
    );

    const result = await withContext(contextA, () =>
      listQuestionBanksTool.execute({ query: 'bio', cursor: 'cur' }, options),
    );

    expect(mocks.bankList).toHaveBeenCalledWith({ q: 'bio', cursor: 'cur', limit: 20 }, contextA);
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'tool_call',
        label: 'list_question_banks start',
        data: { hasQuery: true, hasCursor: true },
      }),
    );
    expect(result).toEqual({
      type: 'question_bank_list',
      questionBanks: [
        {
          id: 'bank-1',
          name: 'Biology bank',
          description: 'Exam questions',
          questionCount: 3,
          visibility: 'personal',
        },
      ],
      hasMore: false,
      nextCursor: null,
      total: 1,
    });
  });

  it('bounds the page to 20 banks and maps errors', async () => {
    const items = Array.from({ length: 21 }, (_, index) => ({
      ...bankRow,
      id: `bank-${index}`,
    }));
    mocks.bankList.mockResolvedValue(ok({ items, hasMore: false, nextCursor: 'next' }));
    const result = await withContext(contextA, () => listQuestionBanksTool.execute({}, options));
    expect(
      isRecord(result) && Array.isArray(result.questionBanks) ? result.questionBanks : [],
    ).toHaveLength(20);
    expect(result).toMatchObject({ hasMore: true, nextCursor: 'next' });

    mocks.bankList.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    expect(
      isErrorResult(
        await withContext(contextA, () => listQuestionBanksTool.execute({}, options)),
        'FORBIDDEN',
      ),
    ).toBe(true);
  });
});

describe('list_questions', () => {
  it('forwards filters and page, maps readable questions and omits an unavailable answer key', async () => {
    mocks.questionList.mockResolvedValue(
      ok({ items: [learnerQuestionRow], total: 1, page: 1, limit: 20 }),
    );

    const result = await withContext(contextA, () =>
      listQuestionsTool.execute(
        { query: 'organelle', bankId: 'bank-1', type: 'mcq', page: 1 },
        options,
      ),
    );

    expect(mocks.questionList).toHaveBeenCalledWith(contextA, {
      search: 'organelle',
      bankId: 'bank-1',
      type: 'mcq',
      page: 1,
      limit: 20,
    });
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'tool_call',
        label: 'list_questions start',
        data: { hasQuery: true, hasBankId: true, type: 'mcq', page: 1 },
      }),
    );
    expect(mocks.bankGetById).toHaveBeenCalledWith('bank-1', contextA);
    expect(result).toMatchObject({
      type: 'question_list',
      page: 1,
      hasMore: false,
      total: 1,
    });
    const question =
      isRecord(result) && Array.isArray(result.questions) ? result.questions[0] : null;
    expect(isRecord(question)).toBe(true);
    if (!isRecord(question)) return;
    expect(question).toMatchObject({
      id: 'q-1',
      type: 'mcq',
      content: 'Which organelle makes ATP?',
      bankId: 'bank-1',
      bankName: 'Biology bank',
      topics: [{ id: 'topic-1', name: 'Cells' }],
    });
    expect(Object.hasOwn(question, 'explanation')).toBe(false);
    expect(Object.hasOwn(question, 'modelAnswer')).toBe(false);
    const returnedOptions = Array.isArray(question.options) ? question.options : [];
    expect(returnedOptions).toHaveLength(2);
    expect(returnedOptions.every((option) => isRecord(option) && !('isCorrect' in option))).toBe(
      true,
    );
  });

  it('includes the answer key only when the controller returned it for the caller', async () => {
    mocks.questionList.mockResolvedValue(
      ok({ items: [staffQuestionRow], total: 1, page: 1, limit: 20 }),
    );

    const result = await withContext(contextA, () => listQuestionsTool.execute({}, options));
    const question =
      isRecord(result) && Array.isArray(result.questions) ? result.questions[0] : null;
    expect(isRecord(question)).toBe(true);
    if (!isRecord(question)) return;
    expect(question.explanation).toBe('Mitochondria produce ATP through respiration.');
    expect(question.modelAnswer).toBeNull();
    const optionsReturned = Array.isArray(question.options) ? question.options : [];
    expect(optionsReturned).toMatchObject([
      { id: 'opt-1', isCorrect: true },
      { id: 'opt-2', isCorrect: false },
    ]);
  });

  it('forwards the spelling type filter to the question controller', async () => {
    mocks.questionList.mockResolvedValue(
      ok({
        items: [{ ...learnerQuestionRow, type: 'spelling', question_answers: [] }],
        total: 1,
        page: 1,
        limit: 20,
      }),
    );

    const result = await withContext(contextA, () =>
      listQuestionsTool.execute({ type: 'spelling' }, options),
    );

    expect(mocks.questionList).toHaveBeenCalledWith(contextA, {
      type: 'spelling',
      page: 1,
      limit: 20,
    });
    expect(result).toMatchObject({
      type: 'question_list',
      questions: [{ id: 'q-1', type: 'spelling' }],
    });
  });

  it('bounds the page to 20 questions and reports hasMore from the total', async () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      ...learnerQuestionRow,
      id: `q-${index}`,
    }));
    mocks.questionList.mockResolvedValue(ok({ items, total: 45, page: 2, limit: 20 }));

    const result = await withContext(contextA, () =>
      listQuestionsTool.execute({ page: 2 }, options),
    );

    expect(result).toMatchObject({ page: 2, hasMore: true, total: 45 });
    expect(
      isRecord(result) && Array.isArray(result.questions) ? result.questions : [],
    ).toHaveLength(20);
  });

  it('cuts an oversized page of 50 questions to 20 and reports hasMore', async () => {
    const items = Array.from({ length: 50 }, (_, index) => ({
      ...learnerQuestionRow,
      id: `q-${index}`,
    }));
    mocks.questionList.mockResolvedValue(ok({ items, total: 50, page: 1, limit: 20 }));

    const result = await withContext(contextA, () =>
      listQuestionsTool.execute({ page: 1 }, options),
    );

    expect(result).toMatchObject({ page: 1, hasMore: true, total: 50 });
    expect(
      isRecord(result) && Array.isArray(result.questions) ? result.questions : [],
    ).toHaveLength(20);
  });

  it('maps a refused question list to an error result', async () => {
    mocks.questionList.mockResolvedValue(failure('UNPROCESSABLE_ENTITY', 422));
    expect(
      isErrorResult(
        await withContext(contextA, () => listQuestionsTool.execute({ page: 1 }, options)),
        'UNPROCESSABLE_ENTITY',
      ),
    ).toBe(true);
    expect(mocks.questionList).toHaveBeenCalled();
  });
});

describe('get_question', () => {
  it('reads one question and adds the bank name', async () => {
    mocks.questionGetById.mockResolvedValue(ok(staffQuestionRow));

    const result = await withContext(contextA, () =>
      getQuestionTool.execute({ questionId: 'q-1' }, options),
    );

    expect(mocks.questionGetById).toHaveBeenCalledWith('q-1', contextA);
    expect(result).toMatchObject({
      type: 'question',
      question: {
        id: 'q-1',
        bankId: 'bank-1',
        bankName: 'Biology bank',
        explanation: 'Mitochondria produce ATP through respiration.',
        options: [
          { id: 'opt-1', content: 'Mitochondrion', orderIndex: 0, isCorrect: true },
          { id: 'opt-2', content: 'Nucleus', orderIndex: 1, isCorrect: false },
        ],
      },
    });
  });

  it('keeps explanation, model answer and correct flags absent for a learner', async () => {
    mocks.questionGetById.mockResolvedValue(ok(learnerQuestionRow));

    const result = await withContext(contextA, () =>
      getQuestionTool.execute({ questionId: 'q-1' }, options),
    );
    const question = isRecord(result) ? result.question : null;
    expect(isRecord(question)).toBe(true);
    if (!isRecord(question)) return;
    expect(Object.hasOwn(question, 'explanation')).toBe(false);
    expect(Object.hasOwn(question, 'modelAnswer')).toBe(false);
    const returnedOptions = Array.isArray(question.options) ? question.options : [];
    expect(returnedOptions.every((option) => isRecord(option) && !('isCorrect' in option))).toBe(
      true,
    );
  });

  it('answers NOT_FOUND for an unreadable, deleted or held question', async () => {
    mocks.questionGetById.mockResolvedValue(failure('NOT_FOUND'));
    expect(
      isErrorResult(
        await withContext(contextA, () => getQuestionTool.execute({ questionId: 'q-2' }, options)),
        'NOT_FOUND',
      ),
    ).toBe(true);
  });
});

describe('reveal_question', () => {
  it('uses the study-reveal controller path and maps its answer', async () => {
    mocks.studyReveal.mockResolvedValue(ok(revealData));

    const result = await withContext(contextA, () =>
      revealQuestionTool.execute({ questionId: 'q-1', includeCorrectOptions: true }, options),
    );

    expect(mocks.studyReveal).toHaveBeenCalledWith('q-1', { includeKey: true }, contextA);
    expect(mocks.questionGetById).not.toHaveBeenCalled();
    expect(result).toEqual({
      type: 'question_answer',
      questionId: 'q-1',
      questionType: 'mcq',
      explanation: 'Mitochondria produce ATP through respiration.',
      modelAnswer: null,
      correctOptionIds: ['opt-1'],
      acceptedAnswers: [],
    });
  });

  it('forwards accepted spellings from a spelling reveal and traces the key', async () => {
    mocks.studyReveal.mockResolvedValue(
      ok({
        type: 'spelling',
        explanation: 'Remember the silent letter.',
        modelAnswer: null,
        correctOptionIds: [],
        acceptedAnswers: ['house', 'home'],
      }),
    );

    const result = await withContext(contextA, () =>
      revealQuestionTool.execute({ questionId: 'q-spell', includeCorrectOptions: true }, options),
    );

    expect(result).toEqual({
      type: 'question_answer',
      questionId: 'q-spell',
      questionType: 'spelling',
      explanation: 'Remember the silent letter.',
      modelAnswer: null,
      correctOptionIds: [],
      acceptedAnswers: ['house', 'home'],
    });
    expect(mocks.enqueueTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'tool_result',
        label: 'reveal_question end',
        data: { questionId: 'q-spell', includedKey: true },
      }),
    );
  });

  it('omits includeKey when the user did not ask for correct options', async () => {
    mocks.studyReveal.mockResolvedValue(ok({ ...revealData, correctOptionIds: [] }));
    await withContext(contextA, () => revealQuestionTool.execute({ questionId: 'q-1' }, options));
    expect(mocks.studyReveal).toHaveBeenCalledWith('q-1', {}, contextA);
  });

  it('answers NOT_FOUND when the study-reveal path refuses a held question', async () => {
    mocks.studyReveal.mockResolvedValue(failure('NOT_FOUND'));
    expect(
      isErrorResult(
        await withContext(contextA, () =>
          revealQuestionTool.execute({ questionId: 'q-held' }, options),
        ),
        'NOT_FOUND',
      ),
    ).toBe(true);
  });

  it('maps an unexpected throw without echoing the database message', async () => {
    mocks.studyReveal.mockRejectedValue(new Error('connection refused to 10.0.0.5'));
    const result = await withContext(contextA, () =>
      revealQuestionTool.execute({ questionId: 'q-1' }, options),
    );
    expect(result).toEqual({ type: 'error', error: 'INTERNAL_SERVER' });
    expect(JSON.stringify(result)).not.toContain('10.0.0.5');
  });
});

describe('questionSummary', () => {
  it('rejects a non-record row without throwing', () => {
    const names = new Map<string, string>();
    expect(questionSummary(null, names)).toBeNull();
    expect(questionSummary('not a row', names)).toBeNull();
    expect(questionSummary([], names)).toBeNull();
  });
});

describe('read tool caller identity', () => {
  it('always uses the RequestContext from conversationStorage, never identity fields in tool input', async () => {
    mocks.deckList.mockResolvedValue(ok({ items: [], hasMore: false, nextCursor: null }));
    mocks.deckGetById.mockResolvedValue(ok(deckRow));
    mocks.flashcardList.mockResolvedValue(ok({ items: [], hasMore: false, nextCursor: null }));
    mocks.flashcardGetById.mockResolvedValue(ok(cardRow));
    mocks.bankList.mockResolvedValue(ok({ items: [], hasMore: false, nextCursor: null }));
    mocks.bankGetById.mockResolvedValue(ok(bankRow));
    mocks.questionList.mockResolvedValue(ok({ items: [], total: 0, page: 1, limit: 20 }));
    mocks.questionGetById.mockResolvedValue(ok(learnerQuestionRow));
    mocks.studyReveal.mockResolvedValue(ok({ ...revealData, correctOptionIds: [] }));

    const spoofed = {
      userId: contextB.userId,
      activeOrgId: contextB.activeOrgId,
      accountType: contextB.accountType,
      orgId: contextB.activeOrgId,
    };

    await withContext(contextA, async () => {
      await listDecksTool.execute(spoofed, options);
      await getDeckTool.execute({ deckId: 'deck-1', ...spoofed }, options);
      await listFlashcardsTool.execute(spoofed, options);
      await getFlashcardTool.execute({ flashcardId: 'card-1', ...spoofed }, options);
      await listQuestionBanksTool.execute(spoofed, options);
      await listQuestionsTool.execute(spoofed, options);
      await getQuestionTool.execute({ questionId: 'q-1', ...spoofed }, options);
      await revealQuestionTool.execute({ questionId: 'q-1', ...spoofed }, options);
    });

    const calls = [
      mocks.deckList,
      mocks.deckGetById,
      mocks.flashcardList,
      mocks.flashcardGetById,
      mocks.bankList,
      mocks.bankGetById,
      mocks.questionList,
      mocks.questionGetById,
      mocks.studyReveal,
    ];
    for (const mock of calls) {
      expect(mock).toHaveBeenCalled();
      expect(mock.mock.calls.every((call) => call.includes(contextA))).toBe(true);
      expect(mock.mock.calls.some((call) => call.includes(contextB))).toBe(false);
    }
  });
});

describe('read tool data access', () => {
  it('contains no Supabase client, table query or RPC call in the tool modules', () => {
    const dir = join(process.cwd(), 'packages/server/src/agents/tools/read');
    const files = readdirSync(dir).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(10);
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

  it('tells the model about the read path and the data-access rule', () => {
    expect(systemPrompt).toContain('Resolve a name to an ID first');
    expect(systemPrompt).toContain('list_decks with query then get_deck');
    expect(systemPrompt).toContain('list_flashcards with query, deckIds, topicIds or untagged');
    expect(systemPrompt).toContain('list_topics with query');
    expect(systemPrompt).toContain('list_question_banks with query then list_questions');
    expect(systemPrompt).toContain('Never invent an ID, a card, a question or an option');
    expect(systemPrompt).toContain("Every read runs with the user's own account");
    expect(systemPrompt).toContain('at most 20 items and hasMore');
    expect(systemPrompt).toContain('reveal_question');
    expect(systemPrompt).toContain('accepted spellings');
  });
});
