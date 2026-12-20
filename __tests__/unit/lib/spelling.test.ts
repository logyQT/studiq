import { isSpellingCorrect, normalizeSpelling } from '@studiq/server/lib/spelling';
import { describe, expect, it } from 'vitest';

describe('spelling grading', () => {
  it('ignores outer whitespace and letter case', () => {
    expect(isSpellingCorrect('  HOUSE  ', ['house'])).toBe(true);
    expect(normalizeSpelling('  House  ')).toBe('house');
  });

  it('accepts any listed variant', () => {
    expect(isSpellingCorrect('color', ['colour', 'color'])).toBe(true);
  });

  it('requires diacritics', () => {
    expect(isSpellingCorrect('zolc', ['żółć'])).toBe(false);
    expect(isSpellingCorrect('ŻÓŁĆ', ['żółć'])).toBe(true);
  });

  it('treats composed and decomposed accents as the same spelling', () => {
    expect(isSpellingCorrect('cafe\u0301', ['caf\u00e9'])).toBe(true);
  });

  it('does not accept an empty answer', () => {
    expect(isSpellingCorrect('   ', ['house'])).toBe(false);
    expect(isSpellingCorrect('', ['house'])).toBe(false);
  });
});
