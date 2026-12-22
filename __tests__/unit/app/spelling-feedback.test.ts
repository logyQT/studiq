import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SpellingFeedback } from '@/components/quiz/spelling-feedback';
import en from '@/i18n/messages/en.json';

const copy = createTranslator({ locale: 'en', messages: en, namespace: 'SpellingFeedback' });

const provider = (child: ReactElement) =>
  createElement(NextIntlClientProvider, { locale: 'en', messages: en }, child);

function render(
  attempt: string,
  accepted: readonly string[],
  answerLabel?: 'yours' | 'selected' | 'student',
): string {
  return renderToStaticMarkup(
    provider(createElement(SpellingFeedback, { attempt, accepted, answerLabel })),
  );
}

describe('SpellingFeedback', () => {
  it('renders one card with a placement diff for an inserted letter', () => {
    const html = render('hous', ['house']);

    expect(html).toContain(copy('verdict_almost'));
    expect(html).toContain(copy('yours'));
    expect(html).toContain(copy('correct'));
    expect(html).toContain(
      '<span class="rounded-[3px] border-b-[1.5px] border-solid border-green-800 bg-green-500/10 px-0.5 text-green-800 dark:border-green-400 dark:bg-green-500/15 dark:text-green-300">e</span>',
    );
    expect(html).not.toContain('Levenshtein');
    expect(html).not.toContain('#');
  });

  it('keeps a transposition as one red / green unit', () => {
    const html = render('freind', ['friend']);

    expect(html).toContain(copy('verdict_almost'));
    expect(html).toContain('>ei</span>');
    expect(html).toContain('>ie</span>');
    expect(html).toContain('border-dotted');
    expect(html).toContain('border-solid');
  });

  it('marks diacritic mismatches as accents in amber', () => {
    const html = render('zolty', ['żółty']);

    expect(html).toContain(copy('verdict_diacritics'));
    expect(html).toContain('text-warning');
    expect(html).toContain('border-dashed');
  });

  it('treats internal double spacing as a Check spacing result', () => {
    const html = render('good  morning', ['good morning']);

    expect(html).toContain(copy('verdict_spacing'));
    expect(html).not.toContain('<span>Correct</span>');
    expect(html).toContain('text-amber-800');
    expect(html).toContain('whitespace-pre-wrap');
  });

  it('labels word order and spacing with their own verdicts', () => {
    const order = render('a red big house', ['a big red house']);
    const spacing = render('I like it alot', ['I like it a lot']);
    const missing = render('the quick fox', ['the quick brown fox']);

    expect(order).toContain(copy('verdict_word_order'));
    expect(order).toContain('red big');
    expect(order).toContain('big red');
    expect(spacing).toContain(copy('verdict_spacing'));
    expect(spacing).toContain('alot');
    expect(spacing).toContain('a lot');
    expect(missing).toContain(copy('verdict_almost'));
    expect(missing).toContain('>brown</span>');
  });

  it('suppresses all highlight styling for a far miss', () => {
    const html = render('my hovercraft is full', ['the sky is blue']);

    expect(html).toContain(copy('verdict_not_close'));
    expect(html).toContain('my hovercraft is full');
    expect(html).toContain('the sky is blue');
    expect(html).not.toContain('border-dotted');
    expect(html).not.toContain('border-dashed');
    expect(html).not.toContain('border-solid');
  });

  it('renders a clean confirmation row for an exact match', () => {
    const html = render('house', ['house']);

    expect(html).toContain(copy('verdict_correct'));
    expect(html).toContain('✓');
    expect(html).toContain('house');
    expect(html).not.toContain(copy('yours'));
  });

  it('uses teacher answer labels on grading surfaces and renders no verdict dot', () => {
    const selected = render('hous', ['house'], 'selected');
    const student = render('hous', ['house'], 'student');

    expect(selected).toContain(copy('selected'));
    expect(selected).not.toContain(copy('yours'));
    expect(selected).not.toContain('size-2');
    expect(selected).not.toContain('border border-border/70');
    expect(student).toContain(copy('student'));
    expect(student).not.toContain(copy('yours'));
  });

  it('renders nothing for a blank answer or no accepted spellings', () => {
    expect(render('   ', ['house'])).toBe('');
    expect(render('hous', [])).toBe('');
  });
});
