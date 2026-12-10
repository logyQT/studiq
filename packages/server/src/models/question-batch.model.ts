import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

/** The most items one bulk action takes (the page size of the bank list is far below it). */
export const QUESTION_BATCH_MAX = 200;

const ids = z
  .array(z.uuid({ error: ValidationErrorCode.UUID_INVALID }))
  .min(1, { error: ValidationErrorCode.TOO_FEW })
  .max(QUESTION_BATCH_MAX, { error: ValidationErrorCode.TOO_MANY });

export const QuestionBatchDeleteSchema = registry.register(
  'QuestionBatchDeleteRequest',
  z.object({ ids }),
);

export const QuestionBatchTopicsSchema = registry.register(
  'QuestionBatchTopicsRequest',
  z.object({
    ids,
    operation: z.enum(['add', 'remove']),
    topicIds: z
      .array(z.uuid({ error: ValidationErrorCode.UUID_INVALID }))
      .min(1, { error: ValidationErrorCode.TOO_FEW })
      .max(50, { error: ValidationErrorCode.TOO_MANY }),
  }),
);

export const QuestionBatchCopySchema = registry.register(
  'QuestionBatchCopyRequest',
  z.object({ ids, targetBankId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }) }),
);

export type QuestionBatchDeleteInput = z.infer<typeof QuestionBatchDeleteSchema>;
export type QuestionBatchTopicsInput = z.infer<typeof QuestionBatchTopicsSchema>;
export type QuestionBatchCopyInput = z.infer<typeof QuestionBatchCopySchema>;

/** Why an item was left out of a bulk action. A foreign and a missing item answer alike. */
export type QuestionBatchSkipReason = 'NOT_FOUND' | 'FORBIDDEN';

export interface QuestionBatchResult {
  /** The ids that the action reached. */
  done: string[];
  skipped: Array<{ id: string; reason: QuestionBatchSkipReason }>;
}

/** A copy also names the new items: `created[i]` is the copy of `done[i]`. */
export interface QuestionBatchCopyResult extends QuestionBatchResult {
  created: string[];
}
