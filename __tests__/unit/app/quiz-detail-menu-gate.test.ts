/**
 * Guard for the quiz detail action menu entitlement gate.
 *
 * The locked plan still shows the menu with Print, while Edit and Delete are
 * withheld with `quiz.templates`.
 */

import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type * as Ui from '@studiq/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuizDetailClient } from '@/app/(frontend)/edu/quizzes/[id]/detail-client';
import en from '@/i18n/messages/en.json';

const state = vi.hoisted(() => ({
  canTemplates: false,
  quiz: {
    id: 'quiz-1',
    name: 'Locked Quiz',
    description: null,
    quiz_questions: [
      {
        question_id: 'q-1',
        order_index: 0,
        points: 1,
        question: { id: 'q-1', content: 'Which planet is closest to the Sun?', type: 'mcq' },
      },
    ],
  },
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'quiz-1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode }) =>
    createElement('a', { href, ...props }, children),
}));
vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({
    data: state.quiz,
    isLoading: false,
    isPending: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useApiMutation: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/hooks/use-breadcrumbs', () => ({ useBreadcrumbLabel: vi.fn() }));
vi.mock('@/hooks/use-entitlement', () => ({ useEntitlement: () => () => state.canTemplates }));
vi.mock('@/hooks/use-entitlements', () => ({
  useEntitlements: () => ({ isPending: false }),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@studiq/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof Ui>();
  const react = await vi.importActual<typeof React>('react');
  const container = (tag: string, slot: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement(tag, { 'data-slot': slot }, children);
    };
  return {
    ...actual,
    DropdownMenu: container('div', 'dropdown-menu'),
    DropdownMenuTrigger: container('div', 'dropdown-menu-trigger'),
    DropdownMenuContent: container('div', 'dropdown-menu-content'),
    DropdownMenuSeparator: () =>
      react.createElement('hr', { 'data-slot': 'dropdown-menu-separator' }),
    DropdownMenuItem: function MockItem({
      children,
      variant,
      className,
    }: {
      children?: React.ReactNode;
      variant?: string;
      className?: string;
    }) {
      return react.createElement(
        'div',
        { 'data-slot': 'dropdown-menu-item', 'data-variant': variant, className },
        children,
      );
    },
  };
});

function renderDetail(): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(QuizDetailClient),
    ),
  );
}

function menuItems(html: string): string[] {
  return [...html.matchAll(/<div[^>]*data-slot="dropdown-menu-item"[^>]*>(.*?)<\/div>/g)].map(
    ([, body = '']) => body.replace(/<[^>]*>/g, ''),
  );
}

describe('quiz detail action menu entitlement gate', () => {
  beforeEach(() => {
    state.canTemplates = false;
  });

  it('keeps Print and withholds Edit and Delete without quiz.templates', () => {
    const html = renderDetail();

    expect(html).toContain('More actions: Locked Quiz');
    expect(menuItems(html)).toEqual(['Print']);
  });

  it('offers Edit, Print and Delete with quiz.templates', () => {
    state.canTemplates = true;

    const html = renderDetail();

    expect(menuItems(html)).toEqual(['Edit', 'Print', 'Delete']);
  });
});
