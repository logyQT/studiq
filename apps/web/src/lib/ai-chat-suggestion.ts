/**
 * What each greeting chip does (#1214).
 *
 * Two chips are commands: they go to the model like a typed `/summary` or `/explain`, so the
 * transcript holds no turn the model did not write.
 *
 * The other two answer locally with a question ("What topic?"). That local exchange stays in the
 * transcript on purpose: it is the only thing that says what the next message is for, because the
 * chip label is not an instruction and the composer sends the bare answer ("biologia"). The request
 * body therefore carries the local pair. The decision, and why the alternative is worse, is in
 * `docs/ai.md`.
 */

export const SUGGESTION_KEYS = [
  'suggestion_1',
  'suggestion_2',
  'suggestion_3',
  'suggestion_4',
] as const;

export type SuggestionKey = (typeof SUGGESTION_KEYS)[number];

export type SuggestionAction =
  | { kind: 'command'; command: '/summary' | '/explain' }
  | {
      kind: 'local';
      /** The assistant line the UI writes itself; a key under `AiChatPage`. */
      replyKey: 'cta_response_study' | 'cta_response_flashcards';
    };

export const SUGGESTION_ACTIONS: Record<SuggestionKey, SuggestionAction> = {
  suggestion_1: { kind: 'local', replyKey: 'cta_response_study' },
  suggestion_2: { kind: 'local', replyKey: 'cta_response_flashcards' },
  suggestion_3: { kind: 'command', command: '/summary' },
  suggestion_4: { kind: 'command', command: '/explain' },
};
