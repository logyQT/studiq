import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readNumber } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { toolError } from '../shared';
import {
  batchSizeError,
  flashcardIdListSchema,
  runWrite,
  topicIdListSchema,
  WRITE_BATCH_MAX,
} from './shared';

export const updateFlashcardTopicsTool = tool({
  description:
    "Add, remove or replace the topics on 1-50 existing flashcards the current user can update. flashcardIds has 1-50 IDs, topicIds has 0-50 IDs, and operation is add, remove or set. A set with an empty topicIds clears the cards' topics. A call outside those caps is refused with UNPROCESSABLE_ENTITY; split a larger request into batches. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z.object({
    flashcardIds: flashcardIdListSchema.describe('One to fifty flashcard IDs to update'),
    topicIds: topicIdListSchema.describe('Zero to fifty topic IDs'),
    operation: z.enum(['add', 'remove', 'set']).describe('How to apply the topic IDs'),
  }),
  needsApproval: true,
  execute: ({ flashcardIds, topicIds, operation }) => {
    const cardError = batchSizeError(flashcardIds.length);
    if (cardError) return cardError;
    if (topicIds.length > WRITE_BATCH_MAX) return toolError('UNPROCESSABLE_ENTITY');
    return runWrite({
      toolName: 'update_flashcard_topics',
      callData: {
        count: flashcardIds.length,
        topicCount: topicIds.length,
        operation,
      },
      load: (ctx) =>
        flashcardController.batchTopics({ ids: flashcardIds, topicIds, operation }, ctx),
      map: (data) => {
        const updated = isRecord(data) ? readNumber(data, 'updated') : undefined;
        if (updated === undefined) return null;
        return { type: 'flashcard_topics_updated' as const, updated, operation };
      },
      traceResult: (output) => ({ updated: output.updated, operation: output.operation }),
    });
  },
});
