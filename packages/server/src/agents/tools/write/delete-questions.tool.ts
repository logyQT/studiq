import { questionController } from '@studiq/server/controllers/question.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { toolError } from '../shared';
import { batchSizeError, questionIdListSchema, runWrite } from './shared';

type SkippedReason = 'NOT_FOUND' | 'FORBIDDEN';

interface SkippedQuestion {
  id: string;
  reason: SkippedReason;
}

interface BatchDeleteResult {
  done: string[];
  skipped: SkippedQuestion[];
}

function parseBatchDelete(data: unknown): BatchDeleteResult | null {
  if (!isRecord(data)) return null;
  if (!Array.isArray(data.done)) return null;
  if (!Array.isArray(data.skipped)) return null;
  const done: string[] = [];
  for (const id of data.done) {
    if (typeof id !== 'string') return null;
    done.push(id);
  }
  const skipped: SkippedQuestion[] = [];
  for (const entry of data.skipped) {
    if (!isRecord(entry)) return null;
    const id = readString(entry, 'id');
    const reason = readString(entry, 'reason');
    if (!id || (reason !== 'NOT_FOUND' && reason !== 'FORBIDDEN')) return null;
    skipped.push({ id, reason });
  }
  return { done, skipped };
}

export const deleteQuestionsTool = tool({
  description:
    "Delete 1-50 existing questions the current user can delete. questionIds has 1-50 IDs. A call outside 1-50 questions is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan. A batch with no deletable question answers FORBIDDEN.",
  inputSchema: z.object({
    questionIds: questionIdListSchema.describe('One to fifty question IDs to delete'),
  }),
  needsApproval: true,
  execute: ({ questionIds }) => {
    const sizeError = batchSizeError(questionIds.length);
    if (sizeError) return sizeError;
    return runWrite({
      toolName: 'delete_questions',
      callData: { count: questionIds.length },
      load: (ctx) => questionController.batchDelete({ ids: questionIds }, ctx),
      reject: (data) => {
        const result = parseBatchDelete(data);
        if (!result) return toolError('INTERNAL_SERVER');
        if (result.done.length > 0) return null;
        const first = result.skipped[0];
        if (!first) return toolError('INTERNAL_SERVER');
        return toolError(first.reason);
      },
      map: (data) => {
        const result = parseBatchDelete(data);
        if (!result) return null;
        return {
          type: 'questions_deleted' as const,
          deleted: result.done.length,
          skipped: result.skipped,
        };
      },
      traceResult: (output) => ({ deleted: output.deleted, skipped: output.skipped.length }),
    });
  },
});
