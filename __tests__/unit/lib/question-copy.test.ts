import { describe, expect, it } from 'vitest';
import {
  copiedContent,
  COPY_LABEL_MAX_LENGTH,
  DEFAULT_COPY_LABEL,
  QUESTION_CONTENT_MAX_LENGTH,
} from '@studiq/server/lib/question-copy';

// #1357: the text of a copy is the label and then the text of the original, never over 255.

describe('copiedContent', () => {
  it('puts the label before the text', () => {
    expect(copiedContent('(copy)', 'What is 2 + 2?')).toBe('(copy) What is 2 + 2?');
  });

  it('keeps a text that fits, character for character', () => {
    const content = 'x'.repeat(QUESTION_CONTENT_MAX_LENGTH - '(copy) '.length);

    expect(copiedContent('(copy)', content)).toBe(`(copy) ${content}`);
    expect(copiedContent('(copy)', content)).toHaveLength(QUESTION_CONTENT_MAX_LENGTH);
  });

  it('cuts the end of the original, not the label, when both do not fit', () => {
    const copy = copiedContent('(copy)', 'y'.repeat(QUESTION_CONTENT_MAX_LENGTH));

    expect(copy).toHaveLength(QUESTION_CONTENT_MAX_LENGTH);
    expect(copy.startsWith('(copy) y')).toBe(true);
  });

  it('is never over the limit for the longest label', () => {
    const label = 'l'.repeat(COPY_LABEL_MAX_LENGTH);

    const copy = copiedContent(label, 'z'.repeat(QUESTION_CONTENT_MAX_LENGTH));

    expect(copy).toHaveLength(QUESTION_CONTENT_MAX_LENGTH);
    expect(copy.startsWith(`${label} z`)).toBe(true);
  });

  it('keeps the whole original when it is short', () => {
    expect(copiedContent('(kopia)', 'a')).toBe('(kopia) a');
  });

  it('has a default label that fits the request limit', () => {
    expect(DEFAULT_COPY_LABEL.length).toBeLessThanOrEqual(COPY_LABEL_MAX_LENGTH);
  });
});
