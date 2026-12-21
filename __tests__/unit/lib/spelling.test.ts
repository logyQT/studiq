import {
  analyzeSpelling,
  closestSpelling,
  isSpellingCorrect,
  normalizeSpelling,
  stripDiacritics,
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

describe('spelling feedback analysis', () => {
  it('strips diacritics including Polish ł', () => {
    expect(stripDiacritics('Łódź')).toBe('lodz');
    expect(stripDiacritics('żółty')).toBe('zolty');
  });

  it.each([
    ['good moring', 'good morning', 'almost', true],
    ['the quick fox', 'the quick brown fox', 'almost', true],
    ['I am very very happy', 'I am very happy', 'almost', true],
    ['a red big house', 'a big red house', 'word_order', true],
    ['I like it alot', 'I like it a lot', 'spacing', true],
    ['any thing works', 'anything works', 'spacing', true],
    ['zolty', 'żółty', 'diacritics', true],
    ['dzien dobry przyjacelu', 'dzień dobry przyjacielu', 'almost', true],
    ['the black cat', 'the black dog', 'almost', true],
    ['my hovercraft is full', 'the sky is blue', 'not_close', false],
  ] as const)('classifies %j -> %j as %s', (attempt, target, verdictKey, showDiff) => {
    const analysis = analyzeSpelling(attempt, target);

    expect(analysis.verdictKey).toBe(verdictKey);
    expect(analysis.showDiff).toBe(showDiff);
    expect(analysis.attempt).toBe(attempt);
    expect(analysis.target).toBe(target);
  });

  it('collapses outer whitespace and compares case-insensitively', () => {
    const analysis = analyzeSpelling('  GOOD morning  ', 'good morning');

    expect(analysis.distance).toBe(0);
    expect(analysis.verdictKey).toBe('correct');
    expect(analysis.verdictLabel).toBe('Correct');
    expect(analysis.showDiff).toBe(false);
  });

  it('shows a spacing diff instead of Correct when grading rejects internal whitespace', () => {
    expect(isSpellingCorrect('good  morning', ['good morning'])).toBe(false);

    const analysis = analyzeSpelling('good  morning', 'good morning');
    expect(analysis.verdictKey).toBe('spacing');
    expect(analysis.showDiff).toBe(true);
    expect(closestSpelling('good  morning', ['good morning'])?.analysis.verdictKey).toBe('spacing');
  });

  it('shows a single inserted letter on the correct line only', () => {
    const analysis = analyzeSpelling('hous', 'house');

    expect(analysis.verdictKey).toBe('almost');
    expect(analysis.ops).toEqual([
      { type: 'equal', from: 'hous', to: 'hous' },
      { type: 'insert', from: '', to: 'e' },
    ]);
  });

  it('keeps an adjacent transposition as one unit', () => {
    const analysis = analyzeSpelling('freind', 'friend');

    expect(analysis.distance).toBe(1);
    expect(analysis.ops).toEqual([
      { type: 'equal', from: 'fr', to: 'fr' },
      { type: 'transpose', from: 'ei', to: 'ie' },
      { type: 'equal', from: 'nd', to: 'nd' },
    ]);
  });

  it('checks accents before generic closeness', () => {
    const analysis = analyzeSpelling('zolty', 'żółty');

    expect(analysis.verdictKey).toBe('diacritics');
    expect(analysis.verdictTone).toBe('amber');
    expect(analysis.similarity).toBeCloseTo(0.85, 2);
  });

  it('uses the word-similar boundary at 0.55 and Close match beyond one phrase edit', () => {
    const similarBoundary = analyzeSpelling('z abcdefghijk', 'z abcdefghijklmnopqrst');
    expect(similarBoundary.ops[1]).toMatchObject({ type: 'word-similar' });

    const closeBoundary = analyzeSpelling(
      'alpha bravo charlie delta echo foxtrot',
      'alpha bravo charlie delta golf hotel',
    );
    expect(closeBoundary.verdictKey).toBe('close');
    expect(closeBoundary.showDiff).toBe(true);

    const leadingMissing = analyzeSpelling('quick fox', 'the quick fox');
    expect(leadingMissing.verdictKey).toBe('almost');
  });

  it('keeps a far multi-word miss Not close when no split match exists', () => {
    const analysis = analyzeSpelling('foo bar', 'baz qux quux');

    expect(analysis.distance).toBe(3);
    expect(analysis.verdictKey).toBe('not_close');
    expect(analysis.showDiff).toBe(false);
  });

  it('keeps hierarchical spacing on one-word split/merge and leading character edits', () => {
    expect(analyzeSpelling('alot', 'a lot').verdictKey).toBe('spacing');
    expect(analyzeSpelling('anything', 'any thing').verdictKey).toBe('spacing');
    expect(analyzeSpelling('ouse', 'house').ops[0]).toEqual({
      type: 'insert',
      from: '',
      to: 'h',
    });
  });

  it('uses amber for near misses and muted tone for far misses', () => {
    expect(analyzeSpelling('hous', 'house').verdictTone).toBe('amber');
    expect(analyzeSpelling('elephant', 'cat').verdictTone).toBe('not_close');
  });
});

describe('closestSpelling', () => {
  it('returns null for an empty answer', () => {
    expect(closestSpelling('   ', ['dom'])).toBeNull();
  });

  it('picks the accepted spelling with the highest similarity and first on a tie', () => {
    expect(closestSpelling('domu', ['dom', 'domek'])?.answer).toBe('dom');
    expect(closestSpelling('dam', ['dom', 'dim'])?.answer).toBe('dom');
    expect(closestSpelling('abcde', ['ab', 'abcdefgh'])?.answer).toBe('abcdefgh');
  });

  it('carries the analysis for the closest accepted spelling', () => {
    const feedback = closestSpelling('freind', ['friend']);

    expect(feedback?.answer).toBe('friend');
    expect(feedback?.analysis.verdictKey).toBe('almost');
  });
});
