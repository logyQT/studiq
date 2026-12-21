import {
  closestSpelling,
  isSpellingCorrect,
  levenshteinDistance,
  normalizeSpelling,
} from '@studiq/server/lib/spelling';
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

describe('spelling distance', () => {
  it('counts insertions, deletions and substitutions', () => {
    expect(levenshteinDistance('dom', 'dom')).toBe(0);
    expect(levenshteinDistance('dom', 'domu')).toBe(1);
    expect(levenshteinDistance('domu', 'dom')).toBe(1);
    expect(levenshteinDistance('dom', 'dam')).toBe(1);
    expect(levenshteinDistance('kitten', 'sitting')).toBe(3);
    expect(levenshteinDistance('', 'dom')).toBe(3);
    expect(levenshteinDistance('dom', '')).toBe(3);
  });

  it('uses the same normalisation as grading', () => {
    expect(levenshteinDistance('  HOUSE  ', 'house')).toBe(0);
    expect(levenshteinDistance('zolc', 'żółć')).toBe(4);
    expect(levenshteinDistance('cafe\u0301', 'caf\u00e9')).toBe(0);
  });

  it('returns null for an empty answer and picks the nearest accepted spelling', () => {
    expect(closestSpelling('   ', ['dom'])).toBeNull();
    expect(closestSpelling('domu', ['dom', 'domek'])).toEqual({ answer: 'dom', distance: 1 });
    expect(closestSpelling('domek', ['dom', 'domek'])).toEqual({ answer: 'domek', distance: 0 });
  });

  it('keeps the first accepted spelling on a tie', () => {
    expect(closestSpelling('dam', ['dom', 'dim'])).toEqual({ answer: 'dom', distance: 1 });
  });
});
