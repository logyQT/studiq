import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { deckSummary } from '../read/shared';
import { toolError } from '../shared';
import { deckDescriptionSchema, deckNameSchema, runWrite } from './shared';

export const updateDeckTool = tool({
  description:
    "Update the name or description of an existing flashcard deck the current user can update. deckId is required; give at least one of name (1-128 characters after trimming) or description (at most 255 characters). This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan.",
  inputSchema: z
    .object({
      deckId: z.uuid().describe('The deck ID returned by list_decks or given by the user'),
      name: deckNameSchema.optional().describe('The new deck name, 1-128 characters'),
      description: deckDescriptionSchema
        .optional()
        .describe('The new deck description, at most 255 characters'),
    })
    .refine((value) => value.name !== undefined || value.description !== undefined, {
      message: 'Give at least one of name or description',
    }),
  needsApproval: true,
  execute: ({ deckId, name, description }) => {
    if (name === undefined && description === undefined) {
      return toolError('UNPROCESSABLE_ENTITY');
    }
    return runWrite({
      toolName: 'update_deck',
      callData: { deckId, hasName: name !== undefined, hasDescription: description !== undefined },
      load: (ctx) =>
        flashcardDeckController.update(
          deckId,
          {
            ...(name !== undefined ? { name } : {}),
            ...(description !== undefined ? { description } : {}),
          },
          ctx,
        ),
      map: (data) => {
        const deck = deckSummary(data);
        return deck ? { type: 'deck_updated' as const, deck } : null;
      },
      traceResult: (output) => ({ deckId: output.deck.id }),
    });
  },
});
