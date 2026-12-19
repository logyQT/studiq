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
      supabase.from('questions').select('id, explanation, model_answer').in('id', batch),
      supabase
        .from('question_options')
        .select('id, content, question_id, is_correct')
        .in('question_id', batch),
    ]);

    if (questions.error) return mapSupabaseError(questions.error);
    if (options.error) return mapSupabaseError(options.error);

    for (const question of dbRows(questions.data)) {
      keys.set(question.id, {
        explanation: question.explanation,
        modelAnswer: question.model_answer,
        correctOptionIds: [],
        acceptedAnswers: [],
      });
    }
    for (const option of dbRows(options.data)) {
      if (!option.is_correct || !option.question_id) continue;
      const key = keys.get(option.question_id);
      if (!key) continue;
      key.correctOptionIds.push(option.id);
      if (typeof option.content !== 'string') continue;
      if (option.content.length === 0) continue;
      key.acceptedAnswers?.push(option.content);
    }
  }

  return keys;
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
  O extends { id: string },
  T extends { id: string; question_answers?: readonly O[] },
>(
  question: T,
  key: QuestionKey | undefined,
): T & {
  explanation: string | null;
  model_answer: string | null;
  question_answers: Array<O & { is_correct: boolean }>;
} {
  const correct = new Set(key?.correctOptionIds ?? []);
  return {
    ...question,
    explanation: key?.explanation ?? null,
    model_answer: key?.modelAnswer ?? null,
    question_answers: (question.question_answers ?? []).map((option) => ({
      ...option,
      is_correct: correct.has(option.id),
    })),
  };
}
