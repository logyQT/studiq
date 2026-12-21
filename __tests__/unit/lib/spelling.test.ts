import {
  closestSpelling,
  damerauLevenshteinDistance,
  isSpellingCorrect,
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
  it('counts insertions, deletions, substitutions and adjacent transpositions', () => {
    expect(damerauLevenshteinDistance('dom', 'dom')).toBe(0);
    expect(damerauLevenshteinDistance('dom', 'domu')).toBe(1);
    expect(damerauLevenshteinDistance('domu', 'dom')).toBe(1);
    expect(damerauLevenshteinDistance('dom', 'dam')).toBe(1);
    expect(damerauLevenshteinDistance('teh', 'the')).toBe(1);
    expect(damerauLevenshteinDistance('kitten', 'sitting')).toBe(3);
    expect(damerauLevenshteinDistance('', 'dom')).toBe(3);
    expect(damerauLevenshteinDistance('dom', '')).toBe(3);
  });

  it('uses the same normalisation as grading', () => {
    expect(damerauLevenshteinDistance('  HOUSE  ', 'house')).toBe(0);
    expect(damerauLevenshteinDistance('zolc', 'żółć')).toBe(4);
    expect(damerauLevenshteinDistance('cafe\u0301', 'caf\u00e9')).toBe(0);
  });

  it('returns null for an empty answer and picks the nearest accepted spelling', () => {
    expect(closestSpelling('   ', ['dom'])).toBeNull();
    expect(closestSpelling('domu', ['dom', 'domek'])).toEqual({
      answer: 'dom',
      distance: 1,
      similarity: 0.75,
      closeness: 'almost',
    });
    expect(closestSpelling('domek', ['dom', 'domek'])).toEqual({
      answer: 'domek',
      distance: 0,
      similarity: 1,
      closeness: 'almost',
    });
  });

  it('keeps the first accepted spelling on a tie', () => {
    expect(closestSpelling('dam', ['dom', 'dim'])?.answer).toBe('dom');
  });

  it('gates closeness on distance for near misses and normalised similarity otherwise', () => {
    expect(closestSpelling('dam', ['dom'])?.closeness).toBe('almost');
    expect(closestSpelling('hous', ['house', 'home'])?.closeness).toBe('almost');
    expect(closestSpelling('hoos', ['house'])?.closeness).toBe('close');
    expect(closestSpelling('zolty', ['żółty'])?.closeness).toBe('not_close');
    expect(closestSpelling('elephant', ['cat'])?.closeness).toBe('not_close');
  });

  it('prefers the accepted spelling with the higher normalised similarity', () => {
    expect(closestSpelling('abcde', ['ab', 'abcdefgh'])).toMatchObject({
      answer: 'abcdefgh',
      distance: 3,
      similarity: 0.625,
      closeness: 'close',
    });
  });
});
