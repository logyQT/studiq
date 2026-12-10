/** The most characters the text of a question may have (the same bound as create and update). */
export const QUESTION_CONTENT_MAX_LENGTH = 255;

/** The label of a copy when the request names none. */
export const DEFAULT_COPY_LABEL = '(copy)';

/** The longest label a request may name. */
export const COPY_LABEL_MAX_LENGTH = 32;

/**
 * The text of a copy: the label, then the text of the original. When both do not fit, the end of
 * the original is cut, so the label stays and the copy is never refused for a long text.
 */
export function copiedContent(label: string, content: string): string {
  const room = QUESTION_CONTENT_MAX_LENGTH - label.length - 1;
  return `${label} ${content.slice(0, Math.max(0, room))}`;
}

/** The options of a copy: the same text and order, `is_correct` from the key that was read. */
export function copiedOptions(
  options: ReadonlyArray<{
    id: string;
    content: string;
    order_index: number;
    match_group: string | null;
    match_side: string | null;
  }>,
  correctOptionIds: Iterable<string>,
): Array<{
  content: string;
  is_correct: boolean;
  order_index: number;
  match_group: string | null;
  match_side: string | null;
}> {
  const correct = new Set(correctOptionIds);
  return options.map((option) => ({
    content: option.content,
    is_correct: correct.has(option.id),
    order_index: option.order_index,
    match_group: option.match_group,
    match_side: option.match_side,
  }));
}
