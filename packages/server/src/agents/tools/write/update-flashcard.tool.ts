import { flashcardController } from '@studiq/server/controllers/flashcard.controller';
import { isRecord, readString } from '@studiq/server/lib/record';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { toolError } from '../shared';
import { flashcardTextSchema, runWrite } from './shared';

export const updateFlashcardTool = tool({
  description:
    "Update the front or back of one existing flashcard the current user can update. flashcardId is required; give at least one of front or back of 1-5000 characters. This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z
    .object({
      flashcardId: z
        .uuid()
        .describe('The flashcard ID returned by list_flashcards or given by the user'),
      front: flashcardTextSchema.optional().describe('The new card front, 1-5000 characters'),
      back: flashcardTextSchema.optional().describe('The new card back, 1-5000 characters'),
    })
    .refine((value) => value.front !== undefined || value.back !== undefined, {
      message: 'Give at least one of front or back',
    }),
  needsApproval: true,
  execute: ({ flashcardId, front, back }) => {
    if (front === undefined && back === undefined) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'update_flashcard',
      callData: { flashcardId, hasFront: front !== undefined, hasBack: back !== undefined },
      load: (ctx) =>
        flashcardController.update(
          flashcardId,
          {
            ...(front !== undefined ? { front } : {}),
            ...(back !== undefined ? { back } : {}),
          },
          ctx,
        ),
      map: (data) => {
        if (!isRecord(data)) return null;
        const updatedFront = readString(data, 'front');
        const updatedBack = readString(data, 'back');
        if (updatedFront === undefined || updatedBack === undefined) return null;
        return {
          type: 'flashcard_updated' as const,
          flashcardId,
          front: updatedFront,
          back: updatedBack,
        };
      },
      traceResult: (output) => ({ flashcardId: output.flashcardId }),
    });
  },
});
