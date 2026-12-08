import { copiedQuizName, QUIZ_NAME_MAX_LENGTH } from '@studiq/server/lib/quiz-copy';
import { describe, expect, it } from 'vitest';

describe('copiedQuizName (#1321)', () => {
  it.each(['(copy)', '(kopia)'])('cuts a long name so that %s fits', (label) => {
    const copy = copiedQuizName('a'.repeat(QUIZ_NAME_MAX_LENGTH), label);

    expect(copy).toHaveLength(QUIZ_NAME_MAX_LENGTH);
    expect(copy).toBe(`${'a'.repeat(QUIZ_NAME_MAX_LENGTH - label.length - 1)} ${label}`);
  });

  it('does not split a surrogate pair at the cut', () => {
    // 192 units, then an emoji of 2 units: the 193rd unit is the last one that fits.
    const copy = copiedQuizName(`${'a'.repeat(192)}\u{1F600}tail`);

    expect(copy.isWellFormed()).toBe(true);
    expect(copy).toBe(`${'a'.repeat(192)} (copy)`);
  });
});
