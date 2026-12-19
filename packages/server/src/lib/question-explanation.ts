import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import type { ZodIssue } from 'zod';
import { questionTypeContract } from './question-types';

/**
 * The authoring rules for the post-close teaching artefact (R16/R17).
 *
 * An explanation is what a student reads after the close, so it has to teach the reasoning
 * instead of labelling the key: it is required for choice items, has a floor that rules out
 * "B" or "the second one", and may not quote an option back at the reader. An open item has no
 * key, so its artefact is a model answer.
 *
 * Pure on purpose: the server schemas, the question service (for a merged update) and the
 * authoring form (for inline errors) all call these functions, so the rule cannot drift between
 * them.
 */

/** Roughly one sentence of reasoning: below this the text is a label, not a teaching artefact. */
export const EXPLANATION_MIN_LENGTH = 80;
/** 8 × the pre-R16 cap: a paragraph, still bounded so a question list stays small. */
export const EXPLANATION_MAX_LENGTH = 2040;
/** The open item's answer is the same kind of artefact, so it gets the same bound. */
export const MODEL_ANSWER_MAX_LENGTH = 2040;
/**
 * Below this length an option is too generic to be "handed over" by quoting it: "2", "Prawda"
 * or "Wisła" appear in honest explanations by coincidence, not as a leak.
 */
export const VERBATIM_OPTION_MIN_LENGTH = 12;

export function isChoiceType(type: string): boolean {
  return questionTypeContract(type)?.answers.kind === 'choice';
}

function invalidOptionIssue(): ZodIssue {
  return { code: 'custom', path: ['answers'], message: ValidationErrorCode.INVALID_INPUT };
}

/**
 * The option-count rules every question write shares: a choice question has options with a right
 * one, true / false has exactly the two options with exactly one right, open has no options.
 */
export function questionOptionIssues(
  type: string,
  answers: readonly { isCorrect: boolean }[],
): ZodIssue[] {
  const correct = answers.filter((answer) => answer.isCorrect).length;
  if (type === 'mcq' && (answers.length < 2 || correct < 1)) return [invalidOptionIssue()];
  if (type === 'true_false' && (answers.length !== 2 || correct !== 1))
    return [invalidOptionIssue()];
  if (type === 'open' && answers.length > 0) return [invalidOptionIssue()];
  return [];
}

/** What the rules need to judge one item: its type, its two artefacts and its option texts. */
export interface QuestionTextInput {
  type: string;
  explanation: string | null | undefined;
  modelAnswer: string | null | undefined;
  options: readonly string[];
}

function issue(path: string, message: string): ZodIssue {
  return { code: 'custom', path: [path], message };
}

function invalidAnswers(): ZodIssue[] {
  return [issue('answers', ValidationErrorCode.INVALID_INPUT)];
}

/**
 * Every authoring problem of one item, as per-field issues (`explanation`, `modelAnswer`) so the
 * controller answers a 422 the form can render under the right field. An empty list means the
 * item is publishable.
 *
 * Length caps are also enforced by the field schemas; they are not repeated here.
 */
export function questionTextIssues(input: QuestionTextInput): ZodIssue[] {
  const contract = questionTypeContract(input.type);
  if (!contract) return [];
  if (contract.explanation !== 'required') {
    if (contract.modelAnswer === 'required' && !input.modelAnswer?.trim()) {
      return [issue('modelAnswer', ValidationErrorCode.MODEL_ANSWER_REQUIRED)];
    }
    return [];
  }

  const explanation = input.explanation ?? '';
  if (!explanation.trim()) {
    return [issue('explanation', ValidationErrorCode.EXPLANATION_REQUIRED)];
  }
  if (explanation.trim().length < EXPLANATION_MIN_LENGTH) {
    return [issue('explanation', ValidationErrorCode.EXPLANATION_TOO_SHORT)];
  }
  if (namesAnOption(explanation)) {
    return [issue('explanation', ValidationErrorCode.EXPLANATION_NAMES_OPTION)];
  }
  if (quotesAnOption(explanation, input.options)) {
    return [issue('explanation', ValidationErrorCode.EXPLANATION_QUOTES_OPTION)];
  }
  return [];
}

/**
 * The answer-shape rules of one item: a non-open item needs at least one option, and every
 * accepted spelling of a spelling item is correct. Shared by create, update and import paths.
 */
export function questionAnswerIssues(
  type: string,
  answers: readonly { isCorrect: boolean }[],
): ZodIssue[] {
  const rule = questionTypeContract(type)?.answers;
  if (!rule) return [];
  const issues: ZodIssue[] = [];
  if (rule.kind !== 'none' && answers.length === 0) {
    issues.push(issue('answers', ValidationErrorCode.INVALID_INPUT));
  }
  if (rule.kind === 'accepted-spellings' && answers.some((answer) => !answer.isCorrect)) {
    issues.push(issue('answers', ValidationErrorCode.INVALID_INPUT));
  }
  return issues;
}

/**
 * The transfer/import answer shape of one item, driven by the shared type contract. Unlike the
 * lenient authoring check above, an imported question must carry the full answer set, so mcq and
 * true_false enforce their exact counts here.
 */
export function questionTransferAnswerIssues(
  type: string,
  answers: readonly { isCorrect: boolean }[],
): ZodIssue[] {
  const rule = questionTypeContract(type)?.answers;
  if (!rule) return [];
  if (rule.kind === 'none') return answers.length === 0 ? [] : invalidAnswers();
  if (rule.kind === 'accepted-spellings') {
    if (answers.length < rule.min) return invalidAnswers();
    if (answers.some((answer) => !answer.isCorrect)) return invalidAnswers();
    return [];
  }
  const correct = answers.filter((answer) => answer.isCorrect).length;
  if (answers.length < rule.min) return invalidAnswers();
  if (rule.max !== undefined && answers.length > rule.max) return invalidAnswers();
  if (correct < rule.minCorrect) return invalidAnswers();
  if (rule.maxCorrect !== undefined && correct > rule.maxCorrect) return invalidAnswers();
  return [];
}

// A word that turns the next token into a reference to an option, in both product locales.
const OPTION_NOUN =
  'opcj\\p{L}*|odpowied\\p{L}*|wariant\\p{L}*|liter\\p{L}*|option\\p{L}*|answer\\p{L}*|choice\\p{L}*|letter\\p{L}*';
const EN_ORDINAL = 'first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last';
const PL_ORDINAL =
  'pierwsz\\p{L}*|drug\\p{L}*|trzeci\\p{L}*|czwart\\p{L}*|piąt\\p{L}*|szóst\\p{L}*|siódm\\p{L}*|ósm\\p{L}*|dziewiąt\\p{L}*|dziesiąt\\p{L}*|ostatni\\p{L}*';

/**
 * A standalone option letter: "B", "B)", "(B)", "B:" — never a letter inside a word ("Bzdura",
 * "AB", "B2B") and never the English article ("A student…"), which is why the letter has to be
 * followed by a label mark or preceded by an option noun.
 */
const OPTION_LETTER = new RegExp(
  String.raw`(?:^|[\s(])[A-H][).:](?=\s|$)|(?:${OPTION_NOUN})\s*:?\s*\(?[A-Ha-h]\)?(?=\s|$|[,.;:])`,
  'iu',
);

/**
 * An ordinal that points at an option: "the second one", "the last one", "druga odpowiedź",
 * "odpowiedź 2", and a bare numbered label ("1)", "2)") — but never a sentence-initial "2." as in
 * "2. zasada dynamiki", which is a numeral, not a label.
 */
const OPTION_ORDINAL = new RegExp(
  String.raw`\b(?:${EN_ORDINAL})\s+(?:one|option|answer|choice)\b|\b(?:option|answer|choice)\s+(?:number\s+)?(?:${EN_ORDINAL})\b|(?:${PL_ORDINAL})(?:\s+\p{L}+){0,2}\s+(?:${OPTION_NOUN})|(?:${OPTION_NOUN})(?:\s+\p{L}+){0,2}\s+(?:${PL_ORDINAL})|(?:${OPTION_NOUN})\s*(?:nr|number|#)?\s*:?\s*\d+|(?:^|\s)\d{1,2}\)`,
  'iu',
);

/** Whether the text points at an option by its label instead of explaining the reasoning. */
export function namesAnOption(explanation: string): boolean {
  return OPTION_LETTER.test(explanation) || OPTION_ORDINAL.test(explanation);
}

/**
 * Case-, diacritic-, whitespace- and punctuation-insensitive form of a text, so a quoted option
 * is caught however the author retyped it. `ł` does not decompose under NFD, so it is mapped
 * explicitly — "Wisła" and "wisla" are the same option to a reader.
 */
export function normalizeOptionText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Whether the text repeats an option word for word, at the length where that is a real leak. */
export function quotesAnOption(explanation: string, options: readonly string[]): boolean {
  const text = normalizeOptionText(explanation);
  return options.some((option) => {
    const normalized = normalizeOptionText(option);
    return normalized.length >= VERBATIM_OPTION_MIN_LENGTH && text.includes(normalized);
  });
}
