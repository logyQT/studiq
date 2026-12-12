/**
 * Guard for #1844: below `sm` the quiz card shows only the compact row, and
 * `CardOpenButton` is hidden there. The row must carry a real link to the quiz
 * page, or a keyboard or screen-reader user at 375 px cannot open the quiz at
 * all. The link is opt-in, so the deck, topic and bank rows keep their shape.
 */

import { createElement, isValidElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'next-intl';
import Link from 'next/link';
import { describe, expect, it, vi } from 'vitest';
import { findElementOfType } from '#test/helpers/react-tree';
import { CardRow } from '@/components/shared/card-row';
import { QuizCard, type QuizRow } from '@/components/quizzes/quiz-card';
import en from '@/i18n/messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next-intl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next-intl')>()),
  useLocale: () => 'en',
}));
vi.mock('@/components/quizzes/quiz-action-menu', () => ({ QuizActionMenu: () => null }));

const t = createTranslator({ locale: 'en', messages: en, namespace: 'EduQuizzesPage' });

const quiz: QuizRow = {
  id: 'quiz-1',
  name: 'Chapter 5',
  description: 'A reusable quiz',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  created_by: 'user-1',
  quiz_questions: [{ count: 3 }],
};

function rowElement(openHref?: string): ReactElement {
  return CardRow({
    id: quiz.id,
    title: quiz.name,
    count: '3 questions',
    glyph: 'quiz',
    isSelecting: false,
    isSelected: false,
    onToggleSelect: () => {},
    menu: null,
    openHref,
  });
}

describe('quiz row open affordance', () => {
  it('renders a link to the quiz page in the compact row', () => {
    const markup = renderToStaticMarkup(
      createElement(QuizCard, {
        quiz,
        basePath: '/edu/quizzes',
        canManage: true,
        canDelete: true,
        t,
      }),
    );

    expect(markup).toMatch(/<a[^>]*href="\/edu\/quizzes\/quiz-1"/);
    expect(markup).toMatch(/<a[^>]*aria-label="Chapter 5"/);
  });

  it('keeps the link out of the rows that do not pass it', () => {
    expect(findElementOfType(rowElement('/edu/quizzes/quiz-1'), Link)).not.toBeNull();
    expect(findElementOfType(rowElement(), Link)).toBeNull();
  });

  it('stops the link click from also firing the card body', () => {
    const link = findElementOfType(rowElement('/edu/quizzes/quiz-1'), Link);
    if (!link) throw new Error('the compact row has no link');
    if (!isValidElement<{ onClick?: (event: { stopPropagation: () => void }) => void }>(link)) {
      throw new Error('the compact row link is not an element');
    }

    const stopPropagation = vi.fn();
    const onClick = link.props.onClick;
    if (!onClick) throw new Error('the compact row link has no click handler');
    onClick({ stopPropagation });

    expect(stopPropagation).toHaveBeenCalledTimes(1);
  });
});
