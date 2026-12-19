import { isQuestionType, type QuestionType } from '@studiq/server/lib/question-types';

/**
 * Translation key for each question type in the quiz namespaces. Typed by the shared contract so
 * a new type fails the build here instead of falling through to a raw label.
 */
export const QUESTION_TYPE_LABEL_KEYS = {
  mcq: 'type_mcq',
  true_false: 'type_true_false',
  open: 'type_open',
  spelling: 'type_spelling',
} as const satisfies Record<QuestionType, string>;

export type QuestionTypeLabelKey = (typeof QUESTION_TYPE_LABEL_KEYS)[QuestionType];

export function questionTypeLabelKey(type: string): QuestionTypeLabelKey | null {
  return isQuestionType(type) ? QUESTION_TYPE_LABEL_KEYS[type] : null;
}
