import { readFileSync } from 'node:fs';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QuizContent } from '@/components/study/quiz-content';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

// #1677: the quiz list has a page heading, and its namespace keeps no dead copy.

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: undefined, isLoading: true }),
}));
vi.mock('@/hooks/use-entitlement', () => ({ useEntitlement: () => () => true }));
vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({ activeOrg: null, isPending: true }),
}));

describe.each([
  ['en', en, 'Available Quizzes'],
  ['pl', pl, 'Dostępne testy'],
])('quiz list screen (%s)', (locale, messages, title) => {
  it('shows one page heading with the title of the screen', () => {
    const html = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale, messages, timeZone: 'UTC' },
        createElement(QuizContent),
      ),
    );

    expect(html.match(/<h2/g)).toHaveLength(1);
    expect(html).toMatch(new RegExp(`<h2[^>]*>${title}</h2>`));
  });

  it('keeps no key in AppQuizPage that the screen does not use', () => {
    const source = readFileSync('apps/web/src/components/study/quiz-content.tsx', 'utf8');
    const unused = Object.keys(messages.AppQuizPage).filter(
      (key) => !source.includes(`tQuiz('${key}'`) && !source.includes(`labelKey: '${key}'`),
    );

    expect(unused).toEqual([]);
  });
});
