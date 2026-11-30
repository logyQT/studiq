import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import { ImportQuestionsSchema } from '@studiq/server/models/question-transfer.model';
import { describe, expect, it } from 'vitest';
import { questionsFromToolOutput, toImportBody } from '@/lib/ai-questions';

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
  topics: ['Biology'],
};
const open = {
  type: 'open' as const,
  content: 'Describe what the Calvin cycle produces.',
  modelAnswer: 'It fixes carbon dioxide into a three-carbon sugar that becomes glucose.',
};

describe('questionsFromToolOutput', () => {
  it('reads the questions of a successful call, with defaults for what is absent', () => {
    expect(
      questionsFromToolOutput({ type: 'questions', questions: [mcq, open], dropped: 1 }),
    ).toEqual({
      questions: [
        { ...mcq, modelAnswer: '' },
        {
          type: 'open',
          content: open.content,
          answers: [],
          explanation: '',
          modelAnswer: open.modelAnswer,
          topics: [],
        },
      ],
      dropped: 1,
    });
  });

  it('skips an entry with no known type or no text and keeps the rest', () => {
    const read = questionsFromToolOutput({
      type: 'questions',
      questions: [
        { type: 'matching', content: 'x' },
        { type: 'open', content: '  ' },
        'text',
        open,
      ],
    });
    expect(read?.questions.map((question) => question.content)).toEqual([open.content]);
    expect(read?.dropped).toBe(0);
  });

  it.each([
    ['an error output', { type: 'error', error: 'none passed' }],
    ['another tool output', { type: 'notes', sections: [] }],
    ['a list with nothing readable', { type: 'questions', questions: [{ type: 'open' }] }],
    ['no list at all', { type: 'questions' }],
    ['nothing', undefined],
    ['text', 'questions'],
  ])('gives nothing for %s', (_label, output) => {
    expect(questionsFromToolOutput(output)).toBeNull();
  });
});

describe('toImportBody', () => {
  it('leaves out an empty explanation or model answer instead of sending an empty string', () => {
    const read = questionsFromToolOutput({ type: 'questions', questions: [mcq, open] });
    const body = toImportBody(read?.questions ?? []);
    expect(body.questions[0]).not.toHaveProperty('modelAnswer');
    expect(body.questions[1]).not.toHaveProperty('explanation');
    expect(body.questions[1]).toMatchObject({ modelAnswer: open.modelAnswer, answers: [] });
  });
});

describe('the chain from the tool to the import endpoint', () => {
  it('what the tool writes, the client reads and the import body accepts', async () => {
    const output: unknown = await generateQuestionsTool.execute(
      { task: 'photosynthesis', questions: [mcq, open] },
      { toolCallId: 'call', messages: [], context: {} },
    );

    const read = questionsFromToolOutput(output);
    expect(read?.questions).toHaveLength(2);
    expect(ImportQuestionsSchema.safeParse(toImportBody(read?.questions ?? [])).success).toBe(true);
  });
});
