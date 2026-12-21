/**
 * The single source of truth for question types. The API enum, authoring rules, AI prompt and
 * agent tools all derive from this tuple and its per-type contract, so adding a type cannot leave
 * one of those surfaces behind the others.
 */
export const QUESTION_TYPES = ['mcq', 'true_false', 'open', 'spelling'] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export type QuestionTypeAnswerRule =
  | {
      kind: 'choice';
      min: number;
      max?: number;
      minCorrect: number;
      maxCorrect?: number;
    }
  | { kind: 'accepted-spellings'; min: number }
  | { kind: 'none' };

export interface QuestionTypeContract {
  /** Human name used in capability lists and user-facing summaries. */
  displayName: string;
  /** The shape of one valid item, written for the AI prompt. */
  summary: string;
  /** Tool schema description of `answers` for this type. */
  answersRule: string;
  /** Tool schema description of `explanation` for this type. */
  explanationRule: string;
  /** Tool schema description of `modelAnswer` for this type. */
  modelAnswerRule: string;
  answers: QuestionTypeAnswerRule;
  explanation: 'required' | 'optional' | 'none';
  modelAnswer: 'required' | 'none';
}

export const QUESTION_TYPE_CONTRACTS: Record<QuestionType, QuestionTypeContract> = {
  mcq: {
    displayName: 'MCQ',
    summary: 'two or more options, at least one correct',
    answersRule: 'at least two options and at least one correct',
    explanationRule:
      'required: at least one full sentence (80+ characters) that teaches the reasoning. Never point at an option ("B", "the second one") and never repeat an option word for word',
    modelAnswerRule: 'leave out',
    answers: { kind: 'choice', min: 2, minCorrect: 1 },
    explanation: 'required',
    modelAnswer: 'none',
  },
  true_false: {
    displayName: 'True/False',
    summary: 'exactly two options, exactly one correct',
    answersRule: 'exactly two options and exactly one correct',
    explanationRule:
      'required: at least one full sentence (80+ characters) that teaches the reasoning. Never point at an option ("B", "the second one") and never repeat an option word for word',
    modelAnswerRule: 'leave out',
    answers: { kind: 'choice', min: 2, max: 2, minCorrect: 1, maxCorrect: 1 },
    explanation: 'required',
    modelAnswer: 'none',
  },
  open: {
    displayName: 'Open Answer',
    summary: 'no options, with a model answer',
    answersRule: 'leave out',
    explanationRule: 'leave out',
    modelAnswerRule: 'required: the answer a good student would give',
    answers: { kind: 'none' },
    explanation: 'none',
    modelAnswer: 'required',
  },
  spelling: {
    displayName: 'Spelling',
    summary: 'one or more accepted spellings as answers, every one marked isCorrect: true',
    answersRule:
      'one or more accepted spellings; mark every spelling isCorrect: true (leave out options)',
    explanationRule:
      'optional feedback shown after the answer is checked. Do not use it to give away the spelling',
    modelAnswerRule: 'leave out',
    answers: { kind: 'accepted-spellings', min: 1 },
    explanation: 'optional',
    modelAnswer: 'none',
  },
};

export function isQuestionType(value: string): value is QuestionType {
  return Object.hasOwn(QUESTION_TYPE_CONTRACTS, value);
}

function contractFor(type: string): QuestionTypeContract | undefined {
  return isQuestionType(type) ? QUESTION_TYPE_CONTRACTS[type] : undefined;
}

export function questionTypeContract(type: string): QuestionTypeContract | null {
  const contract = contractFor(type);
  return contract === undefined ? null : contract;
}

function joinWithAnd(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function questionRuleSentences(types: readonly QuestionType[]): string[] {
  const contracts = types.flatMap((type) => {
    const contract = contractFor(type);
    return contract ? [{ type, contract }] : [];
  });
  const shapes = contracts.map(({ type, contract }) => `${type} (${contract.summary})`);
  const explanationRequired = contracts
    .filter(({ contract }) => contract.explanation === 'required')
    .map(({ type }) => type);
  const explanationOptional = contracts
    .filter(({ contract }) => contract.explanation === 'optional')
    .map(({ type }) => type);
  const modelAnswer = contracts
    .filter(({ contract }) => contract.modelAnswer === 'required')
    .map(({ type }) => type);
  return [
    `Every question is ${joinWithAnd(shapes)}.`,
    'The question and every option are at most 255 characters.',
    explanationRequired.length > 0
      ? `Every ${joinWithAnd(explanationRequired)} question needs an explanation of at least one full sentence that teaches the reasoning: never point at an option by letter or position ("B", "the second one") and never repeat an option word for word.`
      : '',
    explanationOptional.length > 0
      ? `For ${joinWithAnd(explanationOptional)}, an explanation is optional feedback.`
      : '',
    modelAnswer.length > 0
      ? `Every ${joinWithAnd(modelAnswer)} question needs a model answer.`
      : '',
  ].filter(Boolean);
}

/** The question-authoring paragraph for a list of types, embedded in the system prompt. */
export function questionAuthoringPrompt(types: readonly QuestionType[]): string {
  return [
    ...questionRuleSentences(types),
    'If the tool reports problems, write the failing questions again. The user reviews the questions and chooses where to save them, so do not repeat them in your final message.',
  ].join(' ');
}

export const QUESTION_AUTHORING_PROMPT = questionAuthoringPrompt(QUESTION_TYPES);

/** The shared authoring rules for question write tools, derived from every type contract. */
export const QUESTION_WRITE_AUTHORING_RULES = questionRuleSentences(QUESTION_TYPES).join(' ');

/** Question types as the agent tool description names them. */
export const QUESTION_TYPES_LIST = QUESTION_TYPES.join(', ');

function fieldDescription(rule: (contract: QuestionTypeContract) => string): string {
  return QUESTION_TYPES.flatMap((type) => {
    const contract = contractFor(type);
    return contract ? [`${type}: ${rule(contract)}`] : [];
  }).join('. ');
}

export const ANSWERS_FIELD_DESCRIPTION = fieldDescription((contract) => contract.answersRule);
export const EXPLANATION_FIELD_DESCRIPTION = fieldDescription(
  (contract) => contract.explanationRule,
);
export const MODEL_ANSWER_FIELD_DESCRIPTION = fieldDescription(
  (contract) => contract.modelAnswerRule,
);
