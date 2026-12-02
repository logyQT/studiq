import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { enqueueTrace } from '@studiq/server/lib/trace-queue';
import { z } from '@studiq/server/lib/zod';
import { tool } from 'ai';

const flashcardSchema = z.object({
  front: z.string(),
  back: z.string(),
  topic: z.string().optional(),
});

export const finishTool = tool({
  description:
    'Complete the current task and return the results to the user. Call this after generate_flashcards, generate_notes or generate_questions finishes. After notes or questions use type "chat" with one short sentence as the message; they are already shown to the user.',
  inputSchema: z.object({
    type: z.enum(['chat', 'flashcards']).describe('Type of result to return'),
    message: z.string().optional().describe('Summary message for chat results'),
    deckName: z.string().trim().min(1).max(128).optional().describe('Same name as deck_name'),
    flashcards: z.array(flashcardSchema).optional().describe('Generated flashcards'),
  }),
  execute: ({ type, message, deckName, flashcards }) => {
    const cid = conversationStorage.getStore()?.conversationId;
    enqueueTrace({
      conversationId: cid,
      agentName: 'general',
      eventType: 'tool_call',
      label: 'finish',
      data: { resultType: type, flashcardCount: flashcards?.length ?? 0 },
    });
    if (type === 'flashcards' && flashcards?.length) {
      return {
        type: 'flashcards' as const,
        // No name from the model stays no name: the client applies the localized default (#1212).
        deckName,
        flashcards,
      };
    }
    return { type: 'chat' as const, content: message || '' };
  },
});
