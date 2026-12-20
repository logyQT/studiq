import { flashcardDeckController } from '@studiq/server/controllers/flashcard-deck.controller';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';
import { deckSummary } from '../read/shared';
import { deckDescriptionSchema, deckNameSchema, runWrite } from './shared';

export const createDeckTool = tool({
  description:
    "Create a new personal flashcard deck for the current user. name is 1-128 characters after trimming; description is optional and at most 255 characters. The deck is always personal (no group sharing). This call asks the user for approval before it runs, then applies the caller's own permissions, organisation and plan limits (including the deck count limit).",
  inputSchema: z.object({
    name: deckNameSchema.describe('The deck name, 1-128 characters'),
    description: deckDescriptionSchema
      .optional()
      .describe('Optional deck description, at most 255 characters'),
  }),
  needsApproval: true,
  execute: ({ name, description }) =>
    runWrite({
      toolName: 'create_deck',
      callData: { hasDescription: description !== undefined },
      load: (ctx) =>
        flashcardDeckController.create(
          { name, ...(description !== undefined ? { description } : {}) },
          ctx,
        ),
      map: (data) => {
        const deck = deckSummary(data);
        return deck ? { type: 'deck_created' as const, deck } : null;
      },
      traceResult: (output) => ({ deckId: output.deck.id }),
    }),
});
