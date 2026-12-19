import { AccountType, type RequestContext } from '@studiq/authz';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@studiq/server/lib/zod', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/server/lib/zod')>();
  return { ...actual, registry: { register: vi.fn() } };
});

const generateTextMock = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue({
    text: 'Generated material content',
  }),
);

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>();
  return {
    ...actual,
    generateText: generateTextMock,
  };
});

// webfetchTool resolves DNS via assertSafeExternalUrl before fetching — mock it
// so these tests don't depend on real network/DNS. Public IP by default; tests
// that need a different resolution override with mockResolvedValueOnce.
const dnsLookupMock = vi
  .fn<(...args: unknown[]) => Promise<unknown>>()
  .mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
vi.mock('node:dns/promises', () => ({
  lookup: (...args: unknown[]) => dnsLookupMock(...args),
}));

import { systemPrompt } from '@studiq/server/agents/system';
import { askUserTool } from '@studiq/server/agents/tools/generic/ask-user.tool';
import { extractConceptsTool } from '@studiq/server/agents/tools/generic/extract-concepts.tool';
import {
  BUDGET_CUT_SUFFIX,
  fetchMaterialTool,
  NESTED_SKIPPED_NOTE,
} from '@studiq/server/agents/tools/generic/fetch-material.tool';
import { finishTool } from '@studiq/server/agents/tools/generic/finish.tool';
import { generateFlashcardsTool } from '@studiq/server/agents/tools/generic/generate-flashcards.tool';
import { generateNotesTool } from '@studiq/server/agents/tools/generic/generate-notes.tool';
import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import { webfetchTool } from '@studiq/server/agents/tools/generic/webfetch.tool';
import { NESTED_OUTPUT_CEILING, TOOL_OUTPUT_MAX_CHARS } from '@studiq/server/ai/token-budget';
import { conversationStorage, type RequestBudget } from '@studiq/server/lib/conversation-context';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type { TransferQuestion } from '@studiq/server/models/question-transfer.model';
import { notesFromToolOutput } from '@/lib/ai-notes';
import { asSchema, generateText, type ToolExecutionOptions } from 'ai';
import type { Mock } from 'vitest';

/** The agent context the tool implementations (and these tests) read. */
type ToolContextMock = {
  trace: { log: Mock; getByConversation: Mock; getAll: Mock; clear: Mock };
  state: Record<string, unknown>;
  callbacks: {
    onThinking: Mock;
    onQuestion: Mock;
    onToolCall: Mock;
    onToolResult: Mock;
    onFlashcards: Mock;
    onComplete: Mock;
    onError: Mock;
    onStep: Mock;
  };
  agentRegistry: { get: Mock; getAll: Mock };
};

/** The result `askUserTool` answers with. */
type QuestionToolResult = {
  type: string;
  question: { id: string; question: string; options?: Array<{ label: string; value: string }> };
};

/** `extractConceptsTool` answers with the concepts it parsed out of the task. */
type TermsToolResult = { terms?: Array<{ term: string; definition: string }> };

/** `generateQuestionsTool` answers with the questions that passed, how many did not and why. */
type QuestionsToolResult = {
  type: 'questions';
  questions: TransferQuestion[];
  dropped: number;
  issues: { question: number; field: string; code: string }[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isQuestionToolResult(value: unknown): value is QuestionToolResult {
  return isRecord(value) && isRecord(value.question) && typeof value.question.id === 'string';
}

function isQuestionsToolResult(value: unknown): value is QuestionsToolResult {
  return (
    isRecord(value) &&
    value.type === 'questions' &&
    Array.isArray(value.questions) &&
    typeof value.dropped === 'number' &&
    Array.isArray(value.issues)
  );
}

function expectQuestions(result: unknown): QuestionsToolResult {
  if (!isQuestionsToolResult(result)) {
    throw new Error(`expected a questions result: ${JSON.stringify(result)}`);
  }
  return result;
}

function isTermsToolResult(value: unknown): value is TermsToolResult {
  return (
    isRecord(value) &&
    (!('terms' in value) || value.terms === undefined || Array.isArray(value.terms))
  );
}

/**
 * Runs the value through a tool's input schema the way the SDK does before it calls `execute`,
 * so a test can tell whether the model's input would ever reach the tool.
 */
async function acceptsToolInput(
  schema: Parameters<typeof asSchema>[0],
  value: unknown,
): Promise<boolean> {
  const validate = asSchema(schema).validate;
  if (!validate) throw new Error('the tool input schema has no validate function');
  return (await validate(value)).success;
}

function mockCtx(
  overrides?: Record<string, unknown>,
): ToolContextMock & ToolExecutionOptions<Record<string, unknown>> {
  return {
    toolCallId: 'test-tool-call',
    messages: [],
    context: {},
    trace: { log: vi.fn(), getByConversation: vi.fn(), getAll: vi.fn(), clear: vi.fn() },
    state: {
      text: 'test task',
      file: undefined,
      conversationId: undefined,
      material: 'test material content',
      concepts: undefined,
      results: {},
      metadata: {},
      ...overrides,
    },
    callbacks: {
      onThinking: vi.fn(),
      onQuestion: vi.fn(),
      onToolCall: vi.fn(),
      onToolResult: vi.fn(),
      onFlashcards: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
      onStep: vi.fn(),
    },
    agentRegistry: {
      get: vi.fn(),
      getAll: vi.fn(),
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

const requestContext: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'POST',
  groupIds: [],
  groupRoles: {},
  permissionScopes: {},
};

describe('askUserTool', () => {
  it('returns a question object with generated id', async () => {
    const ctx = mockCtx();
    const result: unknown = await askUserTool.execute(
      { question: 'What topic?', options: [{ label: 'A', value: 'a' }] },
      ctx,
    );
    if (!isQuestionToolResult(result)) throw new Error('expected a question result');
    expect(result.type).toBe('question');
    expect(result.question.id).toMatch(/^q_\d+_/);
    expect(result.question.question).toBe('What topic?');
    expect(result.question.options).toEqual([{ label: 'A', value: 'a' }]);
  });

  it('does not call onQuestion directly — controller handles SSE event', async () => {
    const ctx = mockCtx();
    await askUserTool.execute({ question: 'What topic?' }, ctx);
    expect(ctx.callbacks.onQuestion).not.toHaveBeenCalled();
  });
});

describe('extractConceptsTool', () => {
  it('returns empty terms when no terms in args', async () => {
    const ctx = mockCtx();
    const result = await extractConceptsTool.execute({}, ctx);
    expect(result.terms).toBeUndefined();
  });

  it('returns terms passed in args', async () => {
    const ctx = mockCtx();
    const terms = [{ term: 'T1', definition: 'D1' }];
    const result: unknown = await extractConceptsTool.execute({ terms }, ctx);
    if (!isTermsToolResult(result) || !result.terms) throw new Error('expected tool terms');
    expect(result.terms).toHaveLength(1);
    expect(result.terms[0]?.term).toBe('T1');
  });
});

describe('fetchMaterialTool', () => {
  it('calls generateText and returns content', async () => {
    const ctx = mockCtx();
    const result = await fetchMaterialTool.execute({ topic: 'History', depth: 'basic' }, ctx);
    expect(generateText).toHaveBeenCalledOnce();
    expect(result.content).toBe('Generated material content');
    expect(result.length).toBe('Generated material content'.length);
  });

  it('includes focus areas in prompt when provided', async () => {
    const ctx = mockCtx();
    await fetchMaterialTool.execute({ topic: 'Math', focusAreas: ['Algebra', 'Geometry'] }, ctx);
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining('Algebra') as unknown,
      }),
    );
  });

  it('cuts a long generated text to the tool output cap (R6-B2)', async () => {
    generateTextMock.mockResolvedValueOnce({ text: 'a'.repeat(512 * 1024) });
    const ctx = mockCtx();
    const result = await fetchMaterialTool.execute({ topic: 'History' }, ctx);
    expect(String(result.content).length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS);
    expect(result.truncated).toBe(true);
  });

  it('passes the nested output cap to the model', async () => {
    const ctx = mockCtx();

    await fetchMaterialTool.execute({ topic: 'History' }, ctx);

    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({ maxOutputTokens: NESTED_OUTPUT_CEILING }),
    );
  });

  it('returns the skip note and calls no model when the hold cannot pay (R3-F2)', async () => {
    const budget: RequestBudget = {
      reserved: 32_768,
      stepPrompt: 32_700,
      spent: 0,
      nested: { input: 0, output: 0 },
      committed: 0,
    };

    const result = await conversationStorage.run(
      { conversationId: 'conv-1', requestContext, budget },
      () => fetchMaterialTool.execute({ topic: 'History' }, mockCtx()),
    );

    expect(generateText).not.toHaveBeenCalled();
    expect(result.content).toBe(NESTED_SKIPPED_NOTE);
    expect(budget.committed).toBe(0);
  });

  it('ends a cap-cut generation with the budget marker (R3-F2)', async () => {
    generateTextMock.mockResolvedValueOnce({
      text: 'a'.repeat(TOOL_OUTPUT_MAX_CHARS),
      finishReason: 'length',
      usage: { inputTokens: 200, outputTokens: NESTED_OUTPUT_CEILING },
    });
    const ctx = mockCtx();

    const result = await fetchMaterialTool.execute({ topic: 'History' }, ctx);

    expect(String(result.content).endsWith(BUDGET_CUT_SUFFIX)).toBe(true);
    expect(String(result.content).length).toBeLessThanOrEqual(TOOL_OUTPUT_MAX_CHARS);
  });
});

describe('webfetchTool', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  it('fetches URL and returns content', async () => {
    const ctx = mockCtx();
    fetchMock.mockResolvedValue(new Response('Webpage content about biology.'));
    const result = await webfetchTool.execute({ url: 'https://example.com/biology' }, ctx);
    expect(result.content).toBe('Webpage content about biology.');
    expect(result.url).toBe('https://example.com/biology');
    expect(result.length).toBe(30);
  });

  it('returns error on HTTP failure', async () => {
    const ctx = mockCtx();
    fetchMock.mockResolvedValue(new Response(null, { status: 404, statusText: 'Not Found' }));
    const result = await webfetchTool.execute({ url: 'https://example.com/missing' }, ctx);
    expect(result.error).toContain('HTTP 404');
    expect(result.content).toBe('');
  });

  it('returns error on network failure', async () => {
    const ctx = mockCtx();
    fetchMock.mockRejectedValue(new Error('ENOTFOUND'));
    const result = await webfetchTool.execute({ url: 'https://invalid.example.com' }, ctx);
    expect(result.error).toContain('Fetch failed');
    expect(result.content).toBe('');
  });

  it('stores sourceUrl in result', async () => {
    const ctx = mockCtx();
    fetchMock.mockResolvedValue(new Response('content'));
    const result = await webfetchTool.execute({ url: 'https://example.com/article' }, ctx);
    expect(result.url).toBe('https://example.com/article');
  });

  it('blocks SSRF: never calls fetch for a private/internal target', async () => {
    const ctx = mockCtx();
    const result = await webfetchTool.execute(
      { url: 'http://169.254.169.254/latest/meta-data/' },
      ctx,
    );
    expect(result.content).toBe('');
    expect(result.error).toContain('private/internal address');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('blocks SSRF via DNS rebinding: a public-looking hostname resolving to a private IP', async () => {
    dnsLookupMock.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);
    const ctx = mockCtx();
    const result = await webfetchTool.execute({ url: 'https://looks-safe.example.com/' }, ctx);
    expect(result.error).toContain('private/internal address');
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('systemPrompt', () => {
  const flashcardPaths = systemPrompt.slice(
    systemPrompt.indexOf('For flashcard requests'),
    systemPrompt.indexOf('For study notes'),
  );

  // #1445: the tools take a deck name, but only the prompt can make a real provider send one.
  it('asks for a topic-specific deck name on every flashcard call and the same name on finish', () => {
    expect(flashcardPaths).toContain('Every generate_flashcards call passes deck_name');
    expect(flashcardPaths).toContain('generate_flashcards(task, deck_name');
    expect(flashcardPaths).toContain("2–6 words in the user's language");
    expect(flashcardPaths).toContain('call finish with the same name as deckName');
  });
});

describe('finishTool', () => {
  it('returns flashcards from input args', async () => {
    const ctx = mockCtx();
    const result = await finishTool.execute(
      {
        type: 'flashcards',
        flashcards: [{ front: 'Q', back: 'A' }],
        deckName: 'Test Deck',
        message: 'Done',
      },
      ctx,
    );
    expect(result.type).toBe('flashcards');
    expect(result.flashcards).toHaveLength(1);
    expect(result.deckName).toBe('Test Deck');
  });

  it.each([
    ['a blank name', ''],
    ['a whitespace-only name', '   '],
    ['a name longer than the deck API accepts', 'a'.repeat(129)],
  ])('rejects %s at the input schema, before any card is saved', async (_label, deckName) => {
    expect(
      await acceptsToolInput(finishTool.inputSchema, {
        type: 'flashcards',
        flashcards: [{ front: 'Q', back: 'A' }],
        deckName,
      }),
    ).toBe(false);
  });

  it('accepts a name of exactly the 128 characters the deck API allows', async () => {
    const parsed = await acceptsToolInput(finishTool.inputSchema, {
      type: 'flashcards',
      flashcards: [{ front: 'Q', back: 'A' }],
      deckName: 'a'.repeat(128),
    });
    expect(parsed).toBe(true);
  });

  // #1212: no name from the model stays no name, so the client can apply the localized default
  // instead of a hardcoded English one that always won.
  it.each([undefined, ''])(
    'leaves the deck unnamed when the model gives %j (#1212)',
    async (name) => {
      const ctx = mockCtx();
      const result = await finishTool.execute(
        { type: 'flashcards', flashcards: [{ front: 'Q', back: 'A' }], deckName: name },
        ctx,
      );
      expect(result.type).toBe('flashcards');
      expect(result.deckName).toBe(name);
    },
  );

  it('returns type chat with message when no flashcards', async () => {
    const ctx = mockCtx();
    const result = await finishTool.execute({ message: 'Hello' }, ctx);
    expect(result.type).toBe('chat');
    expect(result.content).toBe('Hello');
  });

  it('returns chat with empty content when no flashcards and no message', async () => {
    const ctx = mockCtx();
    const result = await finishTool.execute({}, ctx);
    expect(result.type).toBe('chat');
    expect(result.content).toBe('');
  });
});

describe('generateNotesTool', () => {
  const input = {
    task: 'notes on photosynthesis',
    title: 'Photosynthesis',
    sections: [
      { heading: 'Light reactions', content: 'Chlorophyll absorbs light.' },
      { heading: 'Calvin cycle', content: 'CO2 is fixed into sugar.' },
    ],
    keyTerms: [{ term: 'Chlorophyll', definition: 'The pigment that absorbs light.' }],
    summary: 'Plants turn light, water and CO2 into sugar.',
  };

  it('returns the notes the model wrote, in reading order', async () => {
    const result = await generateNotesTool.execute(input, mockCtx());
    expect(result).toEqual({
      type: 'notes',
      title: 'Photosynthesis',
      sections: input.sections,
      keyTerms: input.keyTerms,
      summary: input.summary,
    });
  });

  it('accepts notes without key terms and without a summary', async () => {
    const result = await generateNotesTool.execute(
      { task: 't', title: 'Short', sections: [{ heading: 'One', content: 'Body' }] },
      mockCtx(),
    );
    expect(result).toEqual({
      type: 'notes',
      title: 'Short',
      sections: [{ heading: 'One', content: 'Body' }],
      keyTerms: [],
      summary: '',
    });
  });

  it('trims the texts and drops empty sections and nameless terms', async () => {
    const result = await generateNotesTool.execute(
      {
        task: 't',
        title: '  Cells  ',
        sections: [
          { heading: '  Membrane ', content: ' Lipid bilayer. ' },
          { heading: '  ', content: '' },
          { heading: '', content: 'A body without a heading.' },
        ],
        keyTerms: [
          { term: ' Nucleus ', definition: ' Holds the DNA. ' },
          { term: ' ', definition: 'orphan definition' },
        ],
      },
      mockCtx(),
    );
    expect(result).toEqual({
      type: 'notes',
      title: 'Cells',
      sections: [
        { heading: 'Membrane', content: 'Lipid bilayer.' },
        { heading: '', content: 'A body without a heading.' },
      ],
      keyTerms: [{ term: 'Nucleus', definition: 'Holds the DNA.' }],
      summary: '',
    });
  });

  it('answers with an error the model can act on when nothing is left of the notes', async () => {
    const result = await generateNotesTool.execute(
      { task: 't', title: 'Empty', sections: [{ heading: ' ', content: ' ' }] },
      mockCtx(),
    );
    expect(result.type).toBe('error');
    expect(notesFromToolOutput(result)).toBeNull();
  });

  it('keeps a summary-only answer: a short request does not need sections', async () => {
    const result = await generateNotesTool.execute(
      { task: 't', title: 'Tiny', sections: [], summary: 'One line.' },
      mockCtx(),
    );
    expect(result.type).toBe('notes');
  });

  it('what the tool answers is what the chat renders: the client reads the same output', async () => {
    const result = await generateNotesTool.execute(input, mockCtx());
    expect(notesFromToolOutput(result)).toEqual({
      title: 'Photosynthesis',
      sections: input.sections,
      keyTerms: input.keyTerms,
      summary: input.summary,
    });
  });
});

describe('generateFlashcardsTool', () => {
  const cards = [{ front: 'Q', back: 'A' }];
  const inputWithName = (deckName: string) => ({
    task: 'solar system',
    deck_name: deckName,
    flashcards: cards,
  });

  it('keeps the deck name the model chose', async () => {
    const result = await generateFlashcardsTool.execute(
      { task: 'solar system', deck_name: 'Układ Słoneczny', flashcards: cards },
      mockCtx(),
    );
    expect(result).toMatchObject({ type: 'flashcards', deckName: 'Układ Słoneczny' });
  });

  it.each([
    ['a blank name', ''],
    ['a whitespace-only name', '   '],
    ['a name longer than the deck API accepts', 'a'.repeat(129)],
  ])('rejects %s at the input schema, before any card is saved', async (_label, deckName) => {
    expect(
      await acceptsToolInput(generateFlashcardsTool.inputSchema, inputWithName(deckName)),
    ).toBe(false);
  });

  it('accepts a name of exactly the 128 characters the deck API allows', async () => {
    expect(
      await acceptsToolInput(generateFlashcardsTool.inputSchema, inputWithName('a'.repeat(128))),
    ).toBe(true);
  });

  it.each([undefined, ''])(
    'leaves the deck unnamed when the model gives %j (#1212)',
    async (name) => {
      const result = await generateFlashcardsTool.execute(
        { task: 'solar system', deck_name: name, flashcards: cards },
        mockCtx(),
      );
      expect(result).toMatchObject({ type: 'flashcards', deckName: name });
    },
  );
});

describe('generateQuestionsTool', () => {
  const EXPLANATION =
    'Photosynthesis happens in the chloroplasts because they hold chlorophyll, the pigment that captures light energy and turns it into sugar.';

  const mcq = {
    type: 'mcq' as const,
    content: 'Where does photosynthesis take place?',
    answers: [
      { content: 'Chloroplast', isCorrect: true },
      { content: 'Mitochondrion', isCorrect: false },
    ],
    explanation: EXPLANATION,
  };
  const trueFalse = {
    type: 'true_false' as const,
    content: 'Plants release oxygen during photosynthesis.',
    answers: [
      { content: 'True', isCorrect: true },
      { content: 'False', isCorrect: false },
    ],
    explanation:
      'Water is split in the light reactions and the oxygen that is left over leaves the leaf through the stomata as a by-product of the process.',
  };
  const open = {
    type: 'open' as const,
    content: 'Describe what the Calvin cycle produces.',
    modelAnswer:
      'It fixes carbon dioxide into a three-carbon sugar, which the plant turns into glucose.',
  };
  const spelling = {
    type: 'spelling' as const,
    content: 'Write the English word for "dom".',
    answers: [
      { content: 'house', isCorrect: true },
      { content: 'home', isCorrect: true },
    ],
    explanation: 'Both words name a home; keep the silent letters in each spelling.',
  };

  it('returns the valid questions of every type, in order', async () => {
    const result = expectQuestions(
      await generateQuestionsTool.execute(
        { task: 'photosynthesis quiz', questions: [mcq, trueFalse, open, spelling] },
        mockCtx(),
      ),
    );
    expect(result.questions.map((question) => question.type)).toEqual([
      'mcq',
      'true_false',
      'open',
      'spelling',
    ]);
    expect(result.dropped).toBe(0);
    expect(result.issues).toEqual([]);
  });

  it('drops a spelling question whose accepted answer is marked incorrect', async () => {
    const result = expectQuestions(
      await generateQuestionsTool.execute(
        {
          task: 'quiz',
          questions: [
            {
              ...spelling,
              answers: [
                { content: 'house', isCorrect: true },
                { content: 'home', isCorrect: false },
              ],
            },
            open,
          ],
        },
        mockCtx(),
      ),
    );
    expect(result.questions).toHaveLength(1);
    expect(result.issues).toEqual([
      { question: 1, field: 'answers', code: ValidationErrorCode.INVALID_INPUT },
    ]);
  });

  it('drops a question that breaks the explanation rule and names the problem', async () => {
    const result = expectQuestions(
      await generateQuestionsTool.execute(
        {
          task: 'quiz',
          questions: [mcq, { ...trueFalse, explanation: 'Because it does.' }, open],
        },
        mockCtx(),
      ),
    );
    expect(result.questions).toHaveLength(2);
    expect(result.dropped).toBe(1);
    expect(result.issues).toEqual([
      { question: 2, field: 'explanation', code: ValidationErrorCode.EXPLANATION_TOO_SHORT },
    ]);
  });

  it.each([
    [
      'points at an option by letter',
      { ...mcq, explanation: `Option B is right. ${EXPLANATION}` },
      ValidationErrorCode.EXPLANATION_NAMES_OPTION,
    ],
    [
      'repeats an option word for word',
      { ...mcq, explanation: `${EXPLANATION} A mitochondrion is not where it happens.` },
      ValidationErrorCode.EXPLANATION_QUOTES_OPTION,
    ],
  ])('drops an explanation that %s', async (_label, question, code) => {
    const result = await generateQuestionsTool.execute(
      { task: 'quiz', questions: [question, open] },
      mockCtx(),
    );
    expect(expectQuestions(result).issues).toEqual([{ question: 1, field: 'explanation', code }]);
  });

  it('drops an open question without a model answer', async () => {
    const result = expectQuestions(
      await generateQuestionsTool.execute(
        {
          task: 'quiz',
          questions: [mcq, { type: 'open' as const, content: 'Why do leaves look green?' }],
        },
        mockCtx(),
      ),
    );
    expect(result.questions).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ question: 2, field: 'modelAnswer' });
  });

  it('drops a choice question with no correct option', async () => {
    const result = expectQuestions(
      await generateQuestionsTool.execute(
        {
          task: 'quiz',
          questions: [
            { ...mcq, answers: mcq.answers.map((answer) => ({ ...answer, isCorrect: false })) },
            open,
          ],
        },
        mockCtx(),
      ),
    );
    expect(result.questions).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ question: 1, field: 'answers' });
  });

  it('answers with an error the model can act on when nothing is valid', async () => {
    const result = await generateQuestionsTool.execute(
      { task: 'quiz', questions: [{ ...mcq, explanation: 'No.' }] },
      mockCtx(),
    );
    expect(result).toMatchObject({ type: 'error' });
    expect(JSON.stringify(result)).toContain('question 1 explanation');
  });
});
