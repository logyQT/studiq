import { ApiError, getFieldErrorCode } from '@/lib/api';

/** What the composer's picker offers: the types the server can actually read (#1153). */
export const MATERIAL_ACCEPT = '.txt,.md,.markdown';

const MATERIAL_HEADER = 'Material from the attached file "';
const MATERIAL_HEADER_END = '":\n\n';

/**
 * The text part that carries an attached file's text to the model, next to the user's own text
 * part. The chat bubble shows only the user's text and a file chip, so the material stays out of
 * the transcript view; the model and the stored transcript still have it.
 */
export function materialPartText(name: string, content: string): string {
  return `${MATERIAL_HEADER}${name}${MATERIAL_HEADER_END}${content}`;
}

/** The file name of a material part, or `null` when the text is not one. */
export function materialFileName(text: string): string | null {
  if (!text.startsWith(MATERIAL_HEADER)) return null;
  const end = text.indexOf(MATERIAL_HEADER_END, MATERIAL_HEADER.length);
  return end < 0 ? null : text.slice(MATERIAL_HEADER.length, end);
}

/** The `AiChatPage` message key that explains why an attachment could not be used. */
export function materialErrorKey(error: unknown): string {
  if (error instanceof ApiError && error.status === 413) return 'material_too_large';
  const code = getFieldErrorCode(error, 'file');
  switch (code) {
    case 'MATERIAL_UNSUPPORTED_TYPE':
      return 'material_unsupported';
    case 'MATERIAL_NOT_TEXT':
      return 'material_not_text';
    case 'MATERIAL_EMPTY':
      return 'material_empty';
    default:
      return 'material_upload_failed';
  }
}
