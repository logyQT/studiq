import { systemPrompt } from '@studiq/server/agents/system';
import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import { listQuestionsTool } from '@studiq/server/agents/tools/read/list-questions.tool';
import {
  ANSWERS_FIELD_DESCRIPTION,
  QUESTION_AUTHORING_PROMPT,
  QUESTION_TYPE_CONTRACTS,
  QUESTION_TYPES,
  questionAuthoringPrompt,
  type QuestionType,
} from '@studiq/server/lib/question-types';
import { QuestionTypeEnum } from '@studiq/server/models/question.model';
import {
  TransferQuestionSchema,
  type TransferQuestion,
} from '@studiq/server/models/question-transfer.model';
import { asSchema } from 'ai';
import { describe, expect, it } from 'vitest';

const TEACHING =
  'This explanation teaches the reasoning behind the answer without naming any option or repeating its text.';

function validQuestion(type: QuestionType): TransferQuestion {
  const contract = QUESTION_TYPE_CONTRACTS[type];
  let answers: TransferQuestion['answers'] = [];
  if (contract.answers.kind === 'choice') {
    const rule = contract.answers;
    const count = rule.max ?? rule.min;
    answers = Array.from({ length: count }, (_, index) => ({
      content: `Opt ${index + 1}`,
      isCorrect: index < rule.minCorrect,
    }));
  } else if (contract.answers.kind === 'accepted-spellings') {
    answers = [
      { content: 'house', isCorrect: true },
      { content: 'home', isCorrect: true },
    ];
  }
  return {
    type,
    content: `Question for ${type}`,
    topics: [],
    answers,
    ...(contract.explanation === 'required' ? { explanation: TEACHING } : {}),
    ...(contract.explanation === 'optional' ? { explanation: 'Optional feedback.' } : {}),
    ...(contract.modelAnswer === 'required' ? { modelAnswer: 'The model answer.' } : {}),
  };
}

async function acceptsToolInput(
  schema: Parameters<typeof asSchema>[0],
  value: unknown,
): Promise<boolean> {
  const validate = asSchema(schema).validate;
  if (!validate) throw new Error('the tool input schema has no validate function');
  return (await validate(value)).success;
}

describe('the question type contract', () => {
  it('is the source of the API enum and covers every declared type', () => {
    expect([...QuestionTypeEnum.options]).toEqual([...QUESTION_TYPES]);
    expect([...QUESTION_TYPES]).toEqual(
      expect.arrayContaining(['mcq', 'true_false', 'open', 'spelling']),
    );
    expect(Object.keys(QUESTION_TYPE_CONTRACTS).toSorted()).toEqual([...QUESTION_TYPES].toSorted());
    for (const type of QUESTION_TYPES) {
      const contract = QUESTION_TYPE_CONTRACTS[type];
      expect(contract.summary, type).not.toBe('');
      expect(contract.answersRule, type).not.toBe('');
      expect(contract.explanationRule, type).not.toBe('');
      expect(contract.modelAnswerRule, type).not.toBe('');
    }
  });

  it('tells the model how to mark accepted spellings and which artefacts each type needs', () => {
    expect(QUESTION_AUTHORING_PROMPT).toContain('isCorrect: true');
    expect(QUESTION_AUTHORING_PROMPT).toContain(
      'For spelling, an explanation is optional feedback.',
    );
    expect(QUESTION_AUTHORING_PROMPT).toContain('Every open question needs a model answer.');
    expect(QUESTION_AUTHORING_PROMPT).toContain(
      'Every mcq and true_false question needs an explanation',
    );
    expect(QUESTION_AUTHORING_PROMPT).not.toContain('  ');
    expect(ANSWERS_FIELD_DESCRIPTION).toContain('mark every spelling isCorrect: true');

    const singleTypePrompt = questionAuthoringPrompt(['mcq']);
    expect(singleTypePrompt).toContain('Every mcq question needs an explanation');
    expect(singleTypePrompt).not.toContain('  ');
    expect(questionAuthoringPrompt(['spelling'])).toContain(
      'For spelling, an explanation is optional feedback.',
    );
  });

  it('drives the question-authoring paragraph and the quiz capability list in the system prompt', () => {
    expect(systemPrompt).toContain(QUESTION_AUTHORING_PROMPT);
    const quizNames = QUESTION_TYPES.map((type) => QUESTION_TYPE_CONTRACTS[type].displayName).join(
      ', ',
    );
    expect(systemPrompt).toContain(`Quizzes (${quizNames})`);
    for (const type of QUESTION_TYPES) {
      expect(systemPrompt, type).toContain(QUESTION_TYPE_CONTRACTS[type].summary);
    }
  });

  it('drives the generate_questions tool enum, description and validation for every type', async () => {
    for (const type of QUESTION_TYPES) {
      const question = validQuestion(type);
      expect(TransferQuestionSchema.safeParse(question).success, type).toBe(true);
      expect(
        await acceptsToolInput(generateQuestionsTool.inputSchema, {
          task: 'quiz',
          questions: [question],
        }),
        type,
      ).toBe(true);
      expect(generateQuestionsTool.description, type).toContain(type);

      const result: unknown = await generateQuestionsTool.execute(
        { task: 'quiz', questions: [question] },
        { toolCallId: 'call', messages: [], context: {} },
      );
      expect(result, type).toMatchObject({
        type: 'questions',
        dropped: 0,
        issues: [],
        questions: [{ type }],
      });
    }
  });

  it('accepts every type in the list_questions filter and rejects unknown types', async () => {
    for (const type of QUESTION_TYPES) {
      expect(await acceptsToolInput(listQuestionsTool.inputSchema, { type }), type).toBe(true);
    }
    expect(await acceptsToolInput(listQuestionsTool.inputSchema, { type: 'matching' })).toBe(false);
  });
});
