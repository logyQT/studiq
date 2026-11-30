import { sniffMimeType } from '@studiq/server/lib/file-signature';

/**
 * Material the user attaches to the chat, turned into text for the model (#1153).
 *
 * The seam is `MaterialProcessor.toText`: bytes in, `{ content, length }` or `{ error }` out. A
 * processor is chosen by what the **bytes** are, never by the declared `Content-Type`, which is
 * attacker-controlled. Today one processor reads text; an image and an audio signature are
 * recognised and answered with `UNSUPPORTED_TYPE` until the vision (#1154) and transcription
 * (#1156) consumers register theirs in `MATERIAL_PROCESSORS`. Nothing is stored: the file is read
 * in memory, its text goes back to the caller and the bytes are dropped.
 */

/** AI-specific cap, well below the 50 MB media cap: the text goes into the model's context. */
export const MATERIAL_MAX_BYTES = 128 * 1024;

/** What the picker offers and the server reads: plain text and Markdown. */
export const MATERIAL_TEXT_EXTENSIONS = ['txt', 'md', 'markdown'] as const;

export type MaterialErrorCode = 'EMPTY' | 'TOO_LARGE' | 'UNSUPPORTED_TYPE' | 'NOT_TEXT';

export type MaterialResult = { content: string; length: number } | { error: MaterialErrorCode };

export interface MaterialProcessor {
  toText(bytes: Uint8Array): MaterialResult;
}

const textProcessor: MaterialProcessor = {
  toText(bytes) {
    let decoded: string;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { error: 'NOT_TEXT' };
    }
    // A NUL byte is not text, whatever the decoder says: it is how binary data slips through.
    if (decoded.includes('\u0000')) return { error: 'NOT_TEXT' };
    const content = decoded.replace(/^﻿/, '').trim();
    return content === '' ? { error: 'EMPTY' } : { content, length: content.length };
  },
};

/** Recognised by signature, with no consumer yet. */
const unsupported: MaterialProcessor = { toText: () => ({ error: 'UNSUPPORTED_TYPE' }) };

/**
 * The media-type map: the kind of what the bytes are, to the processor that reads it. A later
 * consumer replaces its entry; the route does not change.
 */
export const MATERIAL_PROCESSORS: Readonly<Record<'text' | 'image' | 'audio', MaterialProcessor>> =
  {
    text: textProcessor,
    image: unsupported,
    audio: unsupported,
  };

function hasTextExtension(fileName: string): boolean {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? '';
  return (MATERIAL_TEXT_EXTENSIONS as readonly string[]).includes(extension);
}

/** The text of an attached file, or why it cannot be read. */
export function processMaterial(fileName: string, bytes: Uint8Array): MaterialResult {
  if (bytes.byteLength === 0) return { error: 'EMPTY' };
  if (bytes.byteLength > MATERIAL_MAX_BYTES) return { error: 'TOO_LARGE' };

  const sniffed = sniffMimeType(bytes);
  if (sniffed) {
    return MATERIAL_PROCESSORS[sniffed.startsWith('image/') ? 'image' : 'audio'].toText(bytes);
  }
  // Text has no signature: the name decides what is worth reading as text, and the bytes must
  // then really be text.
  if (!hasTextExtension(fileName)) return { error: 'UNSUPPORTED_TYPE' };
  return MATERIAL_PROCESSORS.text.toText(bytes);
}
