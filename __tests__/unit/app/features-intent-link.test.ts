import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import FeaturesPage from '@/app/(frontend)/features/page';
import pl from '@/i18n/messages/pl.json';

vi.mock('@/components/layout/MarketingShell', async () => {
  const { createElement: h } = await import('react');
  return {
    MarketingShell: ({ children }: { children?: ReactNode }) => h('main', null, children),
  };
});
vi.mock('@/components/marketing/previews/quiz-review-preview', () => ({
  QuizReviewPreview: () => null,
}));
vi.mock('@/components/marketing/previews/generated-cards-preview', () => ({
  GeneratedCardsPreview: () => null,
}));
vi.mock('@/components/marketing/previews/problem-questions-preview', () => ({
  ProblemQuestionsPreview: () => null,
}));
vi.mock('@/components/marketing/previews/seat-pools-preview', () => ({
  SeatPoolsPreview: () => null,
}));

describe('features page CTA sign-up intents (#1192)', () => {
  it('sends the organization card to university-plan and both primary CTAs to start-learning', () => {
    const html = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'pl', messages: pl, timeZone: 'UTC' },
        createElement(FeaturesPage),
      ),
    );

    expect(html).toContain('href="/register?intent=university-plan"');
    expect(html.match(/href="\/register\?intent=start-learning"/g)).toHaveLength(2);
  });
});
