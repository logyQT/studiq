import type { RequestContext } from '@studiq/authz';
import { evaluate, Permission, resolveScope } from '@studiq/server/lib/authz';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { mapSupabaseError } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';

/**
 * One question's answer artefacts: the explanation of a choice item, the model answer of an open
 * item, the ids of the correct options, and the accepted spellings of a spelling item.
 */
export interface QuestionKey {
  explanation: string | null;
  modelAnswer: string | null;
  correctOptionIds: string[];
  acceptedAnswers?: string[];
}

/** The accepted spellings of a key, with an empty list for a key that carries none. */
export function acceptedAnswersOf(key: QuestionKey | undefined): string[] {
  if (!key) return [];
  if (!key.acceptedAnswers) return [];
  return key.acceptedAnswers;
}

/** The fields the staff decision needs; a question row or the bank that holds it. */
export interface QuestionKeyResource {
  created_by: string | null;
  organization_id: string | null;
}

/** Options in display order; a fixture without `order_index` keeps its array position. */
function optionsInOrder<T extends { order_index?: number }>(options: readonly T[]): T[] {
  return options
    .map((option, index) => ({ option, index }))
    .toSorted((a, b) => {
      const left = typeof a.option.order_index === 'number' ? a.option.order_index : a.index;
      const right = typeof b.option.order_index === 'number' ? b.option.order_index : b.index;
      return left - right;
    })
    .map(({ option }) => option);
}

/** How many question ids one key read asks for: keeps every request URL far below limits. */
const KEY_BATCH_SIZE = 200;

/**
 * Whether `ctx` may see the answer key of this question: its author, or a caller whose
 * `question_bank.update` scope reaches it. Synchronous on purpose — the question list decides
 * per row — and the `group` scope is excluded: a share link is not a grant of the keys (R1).
 */
export function canReadQuestionKey(ctx: RequestContext, question: QuestionKeyResource): boolean {
  const scope = resolveScope(ctx, Permission.QUESTION_BANK_UPDATE);
  if (!scope) return false;

  return evaluate({
    scope,
    userId: ctx.userId,
    resource: {
      createdBy: question.created_by ?? '',
      orgId: question.organization_id,
      activeOrgId: ctx.activeOrgId,
    },
  });
}

/**
 * Reads the answer key with the service role — the one function that can still see `is_correct`.
 * It may only be fed ids the caller obtained through a query it was already authorized to run
 * (its own attempt, the assignment it owns, the bank it authors); an id taken from a request
 * body or URL must never reach it.
 */
export async function readQuestionKeys(ids: readonly string[]): Promise<Map<string, QuestionKey>> {
  const keys = new Map<string, QuestionKey>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return keys;

  const supabase = createServiceClient();
  for (let i = 0; i < unique.length; i += KEY_BATCH_SIZE) {
    const batch = unique.slice(i, i + KEY_BATCH_SIZE);
    const [questions, options] = await Promise.all([
      supabase.from('questions').select('id, type, explanation, model_answer').in('id', batch),
      supabase
        .from('question_options')
        .select('id, content, spelling_answer, question_id, is_correct, order_index')
        .in('question_id', batch),
    ]);

    if (questions.error) return mapSupabaseError(questions.error);
    if (options.error) return mapSupabaseError(options.error);

    const spellingIds = new Set<string>();
    for (const question of dbRows(questions.data)) {
      if (question.type === 'spelling') spellingIds.add(question.id);
      keys.set(question.id, {
        explanation: question.explanation,
        modelAnswer: question.model_answer,
        correctOptionIds: [],
        acceptedAnswers: [],
      });
    }
    const orderedOptions = optionsInOrder(dbRows(options.data));
    for (const option of orderedOptions) {
      if (!option.is_correct || !option.question_id) continue;
      const key = keys.get(option.question_id);
      if (!key) continue;
      key.correctOptionIds.push(option.id);
      if (!spellingIds.has(option.question_id)) continue;
      const content =
        typeof option.spelling_answer === 'string' && option.spelling_answer.length > 0
          ? option.spelling_answer
          : option.content;
      if (typeof content !== 'string') continue;
      if (content.length === 0) continue;
      key.acceptedAnswers?.push(content);
    }
  }

  return keys;
}

/** The option content of a spelling copy comes from the key, not the redacted reader column. */
export function withSpellingOptionContents<T extends { content: string; order_index: number }>(
  type: string | null | undefined,
  options: readonly T[],
  key: QuestionKey | undefined,
): T[] {
  if (type !== 'spelling') return [...options];
  const accepted = acceptedAnswersOf(key);
  if (accepted.length === 0) return [...options];
  return optionsInOrder(options).map((option, index) => ({
    ...option,
    content: accepted[index] ?? option.content,
  }));
}

/**
 * Whether this key carries an artefact the review actually renders: an explanation, a model answer
 * or a correct option. An item with none of them renders no key, so reading it burns nothing (R8).
 */
export function carriesAnswerKey(key: QuestionKey | undefined): boolean {
  if (!key) return false;
  if (key.explanation) return true;
  if (key.modelAnswer) return true;
  if (key.correctOptionIds.length > 0) return true;
  return acceptedAnswersOf(key).length > 0;
}

/**
 * Adds the key, the explanation and the model answer to a question the caller may read them for.
 * Callers use it only on staff/grading rows; a reader payload is never passed through here, so it
 * keeps none of the three fields (absent, not null).
 */
export function withAnswerKey<
  O extends { id: string; content?: string; order_index?: number },
  T extends { id: string; type?: string | null },
>(
  question: T & { question_answers?: readonly O[] },
  key: QuestionKey | undefined,
): Omit<T, 'question_answers'> & {
  explanation: string | null;
  model_answer: string | null;
  question_answers: Array<O & { is_correct: boolean }>;
} {
  const correct = new Set(key?.correctOptionIds ?? []);
  const options = question.question_answers ?? [];
  const accepted = question.type === 'spelling' ? acceptedAnswersOf(key) : [];
  const acceptedContentById = new Map<string, string>();
  if (accepted.length > 0) {
    optionsInOrder(options).forEach((option, index) => {
      const content = accepted[index];
      if (content !== undefined) acceptedContentById.set(option.id, content);
    });
  }
  return {
    ...question,
    explanation: key?.explanation ?? null,
    model_answer: key?.modelAnswer ?? null,
    question_answers: options.map((option) => {
      const content = acceptedContentById.get(option.id);
      return {
        ...option,
        ...(content !== undefined ? { content } : {}),
        is_correct: correct.has(option.id),
      };
    }),
  };
}
