/**
 * The names of the flashcard and question write tools. This module is pure
 * data with no imports because the client bundles it to detect successful
 * mutations.
 */
export const WRITE_TOOL_NAMES = [
  'create_deck',
  'update_deck',
  'delete_deck',
  'create_topic',
  'add_flashcards',
  'update_flashcard',
  'update_flashcard_topics',
  'move_flashcards',
  'delete_flashcards',
  'create_question_bank',
  'update_question_bank',
  'delete_question_bank',
  'add_questions',
  'update_question',
  'move_question',
  'delete_questions',
] as const;

export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number];

export function isWriteToolName(value: string): value is WriteToolName {
  return (WRITE_TOOL_NAMES as readonly string[]).includes(value);
}
