import { describe, expect, it } from 'vitest';
import {
  copiedContent,
  copiedOptions,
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

describe('copiedOptions', () => {
  const options = [
    { id: 'a', content: 'one', order_index: 0, match_group: 'g1', match_side: 'left' },
    { id: 'b', content: 'two', order_index: 1, match_group: null, match_side: null },
  ];

  it('keeps text and order and marks only the ids of the key as correct', () => {
    expect(copiedOptions(options, ['b'])).toEqual([
      { content: 'one', is_correct: false, order_index: 0, match_group: 'g1', match_side: 'left' },
      { content: 'two', is_correct: true, order_index: 1, match_group: null, match_side: null },
    ]);
  });

  it('reads the key from any iterable and drops the source ids', () => {
    const copied = copiedOptions(options, new Set(['a']));

    expect(copied.map((option) => option.is_correct)).toEqual([true, false]);
    expect(copied.every((option) => !('id' in option))).toBe(true);
  });

  it('marks nothing correct for an empty key', () => {
    expect(copiedOptions(options, []).some((option) => option.is_correct)).toBe(false);
  });
});
