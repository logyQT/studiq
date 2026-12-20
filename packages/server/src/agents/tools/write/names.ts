/**
 * The names of the flashcard write tools. This module is pure data with no
 * imports because the client bundles it to detect successful mutations.
 */
export const WRITE_TOOL_NAMES = [
  'create_deck',
  'update_deck',
  'delete_deck',
  'add_flashcards',
  'update_flashcard',
  'move_flashcards',
  'delete_flashcards',
] as const;

export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number];

export function isWriteToolName(value: string): value is WriteToolName {
  return (WRITE_TOOL_NAMES as readonly string[]).includes(value);
}
