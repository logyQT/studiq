import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import {
  QuizScoreSummary,
  type QuizScoreSummaryAttempt,
  type QuizScoreSummaryLabels,
} from '@/components/quiz/quiz-score-summary';
import en from '@/i18n/messages/en.json';

/**
 * #1209 — a sealed practice review withholds the held items from `questions` and sends the served
 * auto-graded denominator. The open count must stay the visible one: a held open item is not on
 * the page, so counting it says "you have N open answers" above fewer cards than that.
 */
const labels: QuizScoreSummaryLabels = {
  scorePercent: (percentage) => `Score: ${percentage}%`,
  pointsOutOf: (score, total) => `${score} out of ${total} points`,
  correctOf: (score, total) => `${score} out of ${total} correct`,
  correctClosed: (score, total) => `Correct: ${score} of ${total} graded`,
  openQuestionsLine: (count) => `${count} open questions`,
  openOnlyTitle: 'Open questions only',
  openOnlyDesc: (count) => `${count} open answers`,
};

function render(attempt: QuizScoreSummaryAttempt): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(QuizScoreSummary, { attempt, locale: 'en', labels }),
    ),
  );
}

describe('QuizScoreSummary with a held item', () => {
  it('counts only the visible open questions when the payload reports the served denominator', () => {
    const markup = render({
      score: 1,
      // Three served items: one closed and two open, one open item held.
      totalQuestions: 3,
      totalPoints: null,
      isAssignment: false,
      startedAt: '2026-11-20T10:00:00.000Z',
      questions: [{ type: 'mcq' }, { type: 'open' }],
      gradableCount: 1,
    });

    expect(markup).toContain('Correct: 1 of 1 graded');
    expect(markup).toContain('1 open questions');
    expect(markup).not.toContain('2 open questions');
  });

  it('keeps the derived count when the payload carries no denominator', () => {
    const markup = render({
      score: 1,
      totalQuestions: 2,
      totalPoints: null,
      isAssignment: false,
      startedAt: '2026-11-20T10:00:00.000Z',
      questions: [{ type: 'mcq' }, { type: 'open' }],
    });

    expect(markup).toContain('Correct: 1 of 1 graded');
    expect(markup).toContain('1 open questions');
  });

  it('names only the visible open answers when every visible item is open', () => {
    const markup = render({
      score: 0,
      totalQuestions: 2,
      totalPoints: null,
      isAssignment: false,
      startedAt: '2026-11-20T10:00:00.000Z',
      questions: [{ type: 'open' }],
      gradableCount: 0,
    });

    expect(markup).toContain('Open questions only');
    expect(markup).toContain('1 open answers');
    expect(markup).not.toContain('2 open answers');
  });
});
