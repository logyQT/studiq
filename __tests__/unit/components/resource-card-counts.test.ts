import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import type { Topic } from '@studiq/server/models/topic.model';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DeckCard } from '@/components/flashcards/cards/deck-card';
import { TopicCard } from '@/components/flashcards/cards/topic-card';
import { QuestionBankCard } from '@/components/questions/cards/question-bank-card';
import { QuizCard, type QuizRow } from '@/components/quizzes/quiz-card';
import en from '@/i18n/messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next-intl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next-intl')>()),
  useLocale: () => 'en',
}));
vi.mock('@/components/quizzes/quiz-action-menu', () => ({ QuizActionMenu: () => null }));

const share = {
  sharedGroups: [],
  unshareableGroupIds: [],
  recentGroups: [],
  quickSharingGroupId: null,
  onOpenShare: () => {},
  onShareGroup: () => {},
  onUnshareGroup: () => {},
};

const collectionProps = {
  isSelecting: false,
  isSelected: false,
  onToggleSelect: () => {},
  canUpdate: true,
  canDelete: true,
  onEdit: () => {},
  share,
  onStats: () => {},
  onDelete: () => {},
  onSelect: () => {},
};

const deck: Deck = {
  id: 'deck-1',
  name: 'Cell Biology',
  description: null,
  flashcard_count: 3,
  created_by: 'user-1',
  organization_id: 'org-1',
};

const topic: Topic = {
  id: 'topic-1',
  name: 'Genetics',
  flashcard_count: 5,
  created_by: 'user-1',
};

const bank: QuestionBank = {
  id: 'bank-1',
  name: 'Exam Questions',
  description: null,
  question_count: 4,
  created_by: 'user-1',
  organization_id: 'org-1',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

const quiz: QuizRow = {
  id: 'quiz-1',
  name: 'Chapter 5',
  description: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  created_by: 'user-1',
  quiz_questions: [{ count: 7 }],
};

function renderCard(
  namespace: string,
  render: (t: ReturnType<typeof useTranslations>) => ReactElement,
): string {
  function Card() {
    const t = useTranslations(namespace);
    return render(t);
  }
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(Card),
    ),
  );
}

function occurrences(markup: string, text: string): number {
  return markup.split(text).length - 1;
}

const cases: Array<{
  name: string;
  namespace: string;
  label: string;
  render: (t: ReturnType<typeof useTranslations>) => ReactElement;
}> = [
  {
    name: 'deck',
    namespace: 'EduFlashcardDecksPage',
    label: '3 flashcards',
    render: (t) =>
      createElement(DeckCard, {
        ...collectionProps,
        deck,
        basePath: '/edu/flashcards',
        onExport: () => {},
        onToggleSuspend: () => {},
        t,
      }),
  },
  {
    name: 'topic',
    namespace: 'EduFlashcardTopicsPage',
    label: '5 flashcards',
    render: (t) => createElement(TopicCard, { ...collectionProps, topic, onView: () => {}, t }),
  },
  {
    name: 'question bank',
    namespace: 'QuestionBankManagement',
    label: '4 questions',
    render: (t) =>
      createElement(QuestionBankCard, {
        ...collectionProps,
        bank,
        basePath: '/edu/questions',
        t,
      }),
  },
  {
    name: 'quiz',
    namespace: 'EduQuizzesPage',
    label: '7 questions',
    render: (t) =>
      createElement(QuizCard, {
        quiz,
        basePath: '/edu/quizzes',
        canManage: true,
        canDelete: true,
        t,
      }),
  },
];

describe('resource card counts', () => {
  it.each(cases)(
    'shows the count in the mobile row and the desktop card on $name',
    ({ namespace, render, label }) => {
      const markup = renderCard(namespace, render);
      expect(occurrences(markup, label)).toBe(2);
    },
  );
});
