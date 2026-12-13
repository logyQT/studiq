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
 * The route against the real model client of the app, with the model replaced by the fake
 * inference server (`scripts/fake-llm`) running in this process. What the model receives is read
 * from the server's journal: a slash command becomes an instruction in the system prompt, and the
 * messages the model gets stay exactly what the user typed.
 */

// `model.ts` reads these when it is imported, which happens with the route below.
const FAKE_BASE_URL = vi.hoisted(() => {
  process.env.LLM_PROVIDER = 'fake';
  process.env.LLM_API_KEY = 'qa-fake-key';
  process.env.LLM_MODEL_NAME = 'qa-fake';
  process.env.LLM_BASE_URL = 'http://fake-llm.test/v1';
  return 'http://fake-llm.test/';
});

const sentSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
  tool_choice: z.unknown().optional(),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })).optional(),
});

let teacher!: BeforeResult;
let llm!: FakeLlmApi;
const realFetch = globalThis.fetch;

/** Sends a transcript to the chat route and returns what the model was asked. */
async function ask(transcript: { role: 'user' | 'assistant'; text: string; asked?: boolean }[]) {
  const response = await chatPost(
    createNextRequest(
      'http://localhost/api/v1/ai/chat',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: transcript.map((entry, index) => ({
            id: `m${index}`,
            role: entry.role,
            // `asked`: the assistant put its question with `ask_user`, as a tutor does.
            parts: entry.asked
              ? [
                  {
                    type: 'tool-ask_user',
                    toolCallId: `call_${index}`,
                    state: 'output-available',
                    input: { question: entry.text },
                    output: {
                      type: 'question',
                      question: { id: `q${index}`, question: entry.text },
                    },
                  },
                ]
              : [{ type: 'text', text: entry.text }],
          })),
        }),
      },
      { active_org_id: teacher.orgId ?? '' },
    ),
  );
  // Reading the stream to its end lets the route finish (usage tracking runs in `onFinish`).
  const body = await response.text();

  const [entry] = llm.journal.list();
  const sent = sentSchema.parse(entry?.request);
  const system = sent.messages.find((message) => message.role === 'system')?.content;
  const users = sent.messages.filter((message) => message.role === 'user');
  return {
    status: response.status,
    body,
    system: typeof system === 'string' ? system : '',
    lastUser: users.at(-1)?.content,
    // The conversation as the model received it, system prompt and tool traffic aside.
    history: sent.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({ role: message.role, content: message.content })),
    requests: llm.journal.list().length,
    // The tools the model was offered on the first request.
    toolNames: (sent.tools ?? []).map((tool) => tool.function.name).toSorted(),
    // What the app asked of the model on each request, oldest first.
    toolChoices: llm.journal.list().map((item) => sentSchema.parse(item.request).tool_choice),
  };
}

describe('AI chat route: slash commands (#1150)', () => {
  beforeAll(async () => {
    const modules = await loadFakeLlm();
    // A /quiz turn: the model calls the question tool, then finishes with a sentence.
    const question = {
      type: 'mcq',
      content: 'Where does photosynthesis take place?',
      answers: [
        { content: 'Chloroplast', isCorrect: true },
        { content: 'Mitochondrion', isCorrect: false },
      ],
      explanation:
        'Photosynthesis happens in the chloroplasts because they hold chlorophyll, the pigment that captures light energy and turns it into sugar.',
    };
    const quizFixture = {
      key: 'CMD:quiz',
      case: 'CMD',
      match: { lastUserContains: '/quiz', hasTools: true },
      maxTurns: 50,
      // A turn reports usage like a real provider: a missing count is a provider
      // fault the route now charges the whole hold for (#1712 F1), which would
      // spend this fixture's Lite day after three streams.
      turns: [
        {
          usage: { input: 120, output: 40 },
          toolCalls: [
            {
              id: 'call_questions',
              name: 'generate_questions',
              arguments: { task: 'photosynthesis', questions: [question] },
            },
          ],
        },
        {
          usage: { input: 140, output: 30 },
          match: { hasToolResult: true },
          toolCalls: [
            {
              id: 'call_finish',
              name: 'finish',
              arguments: { type: 'chat', message: 'Here is your quiz.' },
            },
          ],
        },
      ],
    };
    llm = new modules.FakeLlm([
      {
        key: 'CMD:any',
        case: 'CMD',
        match: { hasTools: true },
        maxTurns: 50,
        turns: [{ usage: { input: 120, output: 20 }, content: 'A model answer.' }],
      },
      quizFixture,
    ]);
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url.startsWith(FAKE_BASE_URL) ? llm.handle(request) : realFetch(input, init);
    });

    teacher = await before({ role: 'educator', org: `ai-command-org-${Date.now()}` });
    // AI is a per-member licence (#1511): the seat assignment is what grants `ai.chat`, and the
    // route answers 403 before any model call without it.
    const service = createServiceClient();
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
    // The route reads the seat licence through `seat_pool_token_usage`, which is
    // granted to `authenticated` only. A service-role mock has no actor, so the
    // request must carry the teacher's real session.
    await mockSignedInUser({ email: teacher.email, password: teacher.user.password });
  });

  beforeEach(() => {
    llm.reset();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    if (teacher.orgId) await cleanupOrganizationDeep(teacher.orgId);
  });

  it('gives the model the instruction of /explain and the message as typed', async () => {
    const result = await ask([{ role: 'user', text: '/explain photosynthesis' }]);

    expect(result.status).toBe(200);
    expect(result.body).toContain('A model answer.');
    expect(result.system).toContain('The user invoked the /explain command');
    expect(result.system).toContain('photosynthesis');
    // The base prompt is still there; the instruction is added to it.
    expect(result.system).toContain("StudiQ's built-in AI assistant");
    // The conversation the model sees is the user's own text, not the expanded instruction.
    expect(result.lastUser).toBe('/explain photosynthesis');
  });

  it('asks which concept when /explain has no argument', async () => {
    const result = await ask([{ role: 'user', text: '/explain' }]);

    expect(result.system).toContain('without naming a concept');
    expect(result.system).not.toContain('for this concept:');
  });

  it('treats a retry like the first send: the transcript is all the server needs', async () => {
    const result = await ask([
      { role: 'user', text: 'hello' },
      { role: 'assistant', text: 'Hi! How can I help?' },
      { role: 'user', text: '/explain osmosis' },
    ]);

    expect(result.system).toContain('osmosis');
  });

  it('gives the model the greeting chip turn as history (#1214)', async () => {
    // The chip answered locally ("What topic should the flashcards be about?"), and the user
    // answered with one word. That local turn is the only thing that says what the word is for,
    // so it stays in the request: sending the answer alone would leave the model guessing.
    const result = await ask([
      { role: 'user', text: 'Create flashcards' },
      { role: 'assistant', text: 'What topic should the flashcards be about?' },
      { role: 'user', text: 'photosynthesis' },
    ]);

    expect(result.status).toBe(200);
    expect(result.history).toEqual([
      { role: 'user', content: 'Create flashcards' },
      { role: 'assistant', content: 'What topic should the flashcards be about?' },
      { role: 'user', content: 'photosynthesis' },
    ]);
    // A command governs its own turn only: the answer after the chip is an ordinary message.
    expect(result.system).not.toContain('The user invoked');
  });

  it('forces the question tool on the first step of /quiz and lets the model choose after', async () => {
    const result = await ask([{ role: 'user', text: '/quiz photosynthesis, one question' }]);

    expect(result.system).toContain('The user invoked the /quiz command');
    expect(result.lastUser).toBe('/quiz photosynthesis, one question');
    expect(result.toolChoices).toHaveLength(2);
    expect(JSON.stringify(result.toolChoices[0])).toContain('generate_questions');
    // A top-level `toolChoice` would repeat on every step: the second one is not forced.
    expect(JSON.stringify(result.toolChoices[1] ?? 'auto')).not.toContain('generate_questions');
    // The tool ran for real: its answer carries the validated question.
    expect(result.body).toContain('Where does photosynthesis take place?');
  });

  it('asks for a topic and forces no tool when /quiz has none', async () => {
    const result = await ask([{ role: 'user', text: '/quiz' }]);

    expect(result.system).toContain('without a topic or a text');
    expect(result.toolChoices.map((choice) => JSON.stringify(choice ?? 'auto'))).not.toContain(
      JSON.stringify({ type: 'function', function: { name: 'generate_questions' } }),
    );
  });

  it('turns /summary into an instruction over the conversation, with no tool forced', async () => {
    const result = await ask([
      { role: 'user', text: 'Tell me about osmosis' },
      { role: 'assistant', text: 'Osmosis is the movement of water across a membrane.' },
      { role: 'user', text: '/summary' },
    ]);

    expect(result.system).toContain('The user invoked the /summary command without a text');
    expect(result.system).toContain('the conversation so far');
    expect(result.toolChoices.map((choice) => JSON.stringify(choice ?? 'auto'))).not.toContain(
      JSON.stringify({ type: 'function', function: { name: 'generate_questions' } }),
    );
  });

  it('summarises pasted text with /summary <text>', async () => {
    const result = await ask([{ role: 'user', text: '/summary Mitosis has four phases.' }]);

    expect(result.system).toContain('for this text:');
    expect(result.system).toContain('Mitosis has four phases.');
  });

  describe('/tutor (#1148)', () => {
    it('offers the tutor only what it needs, and starts at question 1', async () => {
      const result = await ask([{ role: 'user', text: '/tutor Mitosis has four phases.' }]);

      expect(result.toolNames).toEqual(['ask_user', 'evaluate_quality']);
      expect(result.system).toContain('You are running a tutoring session');
      expect(result.system).toContain('Mitosis has four phases.');
      expect(result.system).toContain('Put question 1 of 5');
      // The tutor does not inherit the flashcard, note and question rules.
      expect(result.system).not.toContain('generate_flashcards');
    });

    it('an ordinary chat is offered the whole toolset', async () => {
      const result = await ask([{ role: 'user', text: 'hello' }]);

      expect(result.toolNames).toContain('generate_flashcards');
      expect(result.toolNames).toContain('generate_questions');
      expect(result.system).not.toContain('tutoring session');
    });

    it('goes on from the stored transcript: the answer is graded, then question 3 follows', async () => {
      const result = await ask([
        { role: 'user', text: '/tutor Mitosis has four phases.' },
        { role: 'assistant', text: 'Q1: Name the first phase.', asked: true },
        { role: 'user', text: 'Prophase' },
        { role: 'assistant', text: 'Q2: Which phase aligns the chromosomes?', asked: true },
        { role: 'user', text: 'Metaphase' },
      ]);

      expect(result.toolNames).toEqual(['ask_user', 'evaluate_quality']);
      expect(result.system).toContain('answers question 2');
      expect(result.system).toContain('question 3 of 5');
    });

    it('ends with a summary after the last question and asks no more', async () => {
      const questions = [1, 2, 3, 4, 5].flatMap((n) => [
        { role: 'assistant' as const, text: `Q${n}?`, asked: true },
        { role: 'user' as const, text: `answer ${n}` },
      ]);
      const result = await ask([{ role: 'user', text: '/tutor Mitosis' }, ...questions]);

      expect(result.system).toContain('closing summary');
      expect(result.system).toContain('Do not ask another question');
    });
  });

  it.each([
    ['/summary', 'Osmosis is movement of water.'],
    ['/summary Mitosis has four phases.', 'Mitosis has four phases.'],
  ])(
    'recognises %s when a file is attached, as a second part of the message',
    async (label, expected) => {
      // An attachment travels as its own text part (#1153): it must not glue onto the command, and the
      // file's text is what a bare /summary then summarises.
      const response = await chatPost(
        createNextRequest(
          'http://localhost/api/v1/ai/chat',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: [
                {
                  id: 'm0',
                  role: 'user',
                  parts: [
                    { type: 'text', text: label },
                    {
                      type: 'text',
                      text: 'Material from the attached file "notes.txt":\n\nOsmosis is movement of water.',
                    },
                  ],
                },
              ],
            }),
          },
          { active_org_id: teacher.orgId ?? '' },
        ),
      );
      await response.text();
      const sent = sentSchema.parse(llm.journal.list()[0]?.request);
      const system = sent.messages.find((message) => message.role === 'system')?.content;
      expect(String(system)).toContain('The user invoked the /summary command');
      expect(String(system)).toContain(expected);
    },
  );

  it.each([
    ['an ordinary message', [{ role: 'user' as const, text: 'explain photosynthesis' }]],
    ['a slash in the middle', [{ role: 'user' as const, text: 'what is 1/2 of 10' }]],
    ['an unknown command', [{ role: 'user' as const, text: '/nope photosynthesis' }]],
    [
      'the next message after a command',
      [
        { role: 'user' as const, text: '/explain osmosis' },
        { role: 'assistant' as const, text: 'Osmosis is ...' },
        { role: 'user' as const, text: 'thanks, and diffusion?' },
      ],
    ],
  ])('adds no instruction for %s', async (_label, transcript) => {
    const result = await ask(transcript);

    expect(result.status).toBe(200);
    expect(result.system).toContain("StudiQ's built-in AI assistant");
    expect(result.system).not.toContain('invoked the /explain command');
  });
});
