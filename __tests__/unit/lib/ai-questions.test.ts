import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import { ImportQuestionsSchema } from '@studiq/server/models/question-transfer.model';
import { describe, expect, it } from 'vitest';
import {
  gradePractice,
  questionsFromToolOutput,
  toImportBody,
  toQuizQuestions,
} from '@/lib/ai-questions';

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

describe('toQuizQuestions', () => {
  const generated = questionsFromToolOutput({ type: 'questions', questions: [mcq, open] });

  it('maps the set to the view shape with ids that are the positions', () => {
    const mapped = toQuizQuestions(generated?.questions ?? []);
    expect(mapped.map((question) => question.id)).toEqual(['q-0', 'q-1']);
    expect(mapped[0]?.question_answers).toEqual([
      { id: 'a-0-0', content: 'Chloroplast', is_correct: true },
      { id: 'a-0-1', content: 'Mitochondrion', is_correct: false },
    ]);
    expect(mapped[0]?.explanation).toBe(EXPLANATION);
    // An open question has no answers and carries the model answer instead.
    expect(mapped[1]?.question_answers).toEqual([]);
    expect(mapped[1]?.model_answer).toBe(open.modelAnswer);
    expect(mapped[1]?.explanation).toBe('');
  });

  it('keeps the same ids when mapped again, and maps only what the tool kept', () => {
    const once = toQuizQuestions(generated?.questions ?? []);
    expect(toQuizQuestions(generated?.questions ?? [])).toEqual(once);
    const kept = questionsFromToolOutput({
      type: 'questions',
      questions: [mcq, { type: 'bad', content: 'x' }, open],
      dropped: 1,
    });
    expect(toQuizQuestions(kept?.questions ?? [])).toHaveLength(2);
  });
});

const answering =
  (given: Record<string, { optionId?: string; text?: string }>) => (id: string) => ({
    optionId: given[id]?.optionId ?? null,
    text: given[id]?.text ?? '',
  });

describe('gradePractice', () => {
  const questions = toQuizQuestions(
    questionsFromToolOutput({ type: 'questions', questions: [mcq, open] })?.questions ?? [],
  );
  it('scores a closed question by the chosen option and leaves an open one ungraded', () => {
    const right = gradePractice(
      questions,
      answering({ 'q-0': { optionId: 'a-0-0' }, 'q-1': { text: 'Glucose' } }),
      '2026-12-01T10:00:00.000Z',
    );
    expect(right.attempt).toMatchObject({
      score: 1,
      totalQuestions: 2,
      isAssignment: false,
      questions: [{ type: 'mcq' }, { type: 'open' }],
    });
    expect(right.given['q-0']).toEqual({
      selected_answer_id: 'a-0-0',
      text_answer: null,
      is_correct: true,
    });
    // The open answer is kept for the review, and is never marked correct.
    expect(right.given['q-1']).toEqual({
      selected_answer_id: null,
      text_answer: 'Glucose',
      is_correct: false,
    });

    const wrong = gradePractice(questions, answering({ 'q-0': { optionId: 'a-0-1' } }), 'now');
    expect(wrong.attempt.score).toBe(0);
    expect(wrong.given['q-0']?.is_correct).toBe(false);
  });

  it('counts a skipped question as not correct without inventing an answer', () => {
    const skipped = gradePractice(questions, answering({}), 'now');
    expect(skipped.attempt.score).toBe(0);
    expect(skipped.given['q-0']?.selected_answer_id).toBeNull();
  });
});

describe('toQuizQuestions with shuffled options', () => {
  const generated = questionsFromToolOutput({ type: 'questions', questions: [mcq, open] });

  it('moves the options but keeps each id with its own option and its correctness', () => {
    // An rng that always picks the last item of the pool reverses the options.
    const mapped = toQuizQuestions(generated?.questions ?? [], () => 0.999);
    expect(mapped[0]?.question_answers).toEqual([
      { id: 'a-0-1', content: 'Mitochondrion', is_correct: false },
      { id: 'a-0-0', content: 'Chloroplast', is_correct: true },
    ]);
    // The generated order is the default, and an open question has nothing to shuffle.
    expect(toQuizQuestions(generated?.questions ?? [])[0]?.question_answers[0]?.id).toBe('a-0-0');
    expect(mapped[1]?.question_answers).toEqual([]);
  });

  it('still grades by the option that was chosen, wherever it sits', () => {
    const mapped = toQuizQuestions(generated?.questions ?? [], () => 0.999);
    const graded = gradePractice(mapped, answering({ 'q-0': { optionId: 'a-0-0' } }), 'now');
    expect(graded.attempt.score).toBe(1);
  });
});
