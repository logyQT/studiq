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
