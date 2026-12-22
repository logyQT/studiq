import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted((): { autosaveArgs: unknown } => ({
  autosaveArgs: null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations:
    (namespace: string) =>
    (key: string, values?: Record<string, unknown>): string =>
      values ? `${namespace}.${key}:${JSON.stringify(values)}` : `${namespace}.${key}`,
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/hooks/use-quiz-draft-autosave', () => ({
  useQuizDraftAutosave: (args: unknown) => {
    mocks.autosaveArgs = args;
    return { markSaved: vi.fn(), stop: vi.fn(), resume: vi.fn() };
  },
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ data: undefined }) }));

import QuizTakingClient from '@/app/(frontend)/app/study/session/quiz/[attemptId]/quiz-taking-client';

const ATTEMPT = {
  id: 'a-1',
  score: 0,
  total_questions: 2,
  completed_at: null,
  config: { feedbackMode: 'immediate' as const },
  questions: [
    {
      id: 'q-open',
      content: 'Type the verb.',
      type: 'open',
      question_answers: [],
    },
    {
      id: 'q-mcq',
      content: 'What is the capital of Poland?',
      type: 'mcq',
      question_answers: [
        { id: 'o-1', content: 'Warsaw' },
        { id: 'o-2', content: 'Krakow' },
      ],
    },
  ],
  answers: {
    'q-open': { selected_answer_id: null, text_answer: 'zapisana odpowiedź' },
  },
  checkedAnswers: {
    'q-open': {
      questionId: 'q-open',
      correct: null,
      correctOptionIds: [],
      acceptedAnswers: [],
      explanation: 'self-check note',
      modelAnswer: 'write',
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.autosaveArgs = null;
});

describe('quiz taking client initial data', () => {
  it('seeds restored answers and checked feedback from the server attempt', () => {
    const markup = renderToStaticMarkup(
      createElement(QuizTakingClient, { attemptId: 'a-1', initialAttempt: ATTEMPT }),
    );

    expect(markup).toContain('Type the verb.');
    expect(markup).toContain('zapisana odpowiedź');
    expect(markup).toContain('self-check note');
    expect(markup).not.toContain('AppQuizTakingPage.loading');
  });

  it('marks the restored answers saved on the autosave hook before any change', () => {
    renderToStaticMarkup(
      createElement(QuizTakingClient, { attemptId: 'a-1', initialAttempt: ATTEMPT }),
    );

    expect(mocks.autosaveArgs).toMatchObject({
      attemptId: 'a-1',
      initialSaved: {
        questions: ATTEMPT.questions,
        answers: { 'q-open': 'zapisana odpowiedź' },
      },
    });
  });

  it('has no client read of the attempt route', () => {
    const client = readFileSync(
      'apps/web/src/app/(frontend)/app/study/session/quiz/[attemptId]/quiz-taking-client.tsx',
      'utf8',
    );

    expect(client).not.toContain('apiGet');
    expect(client).not.toContain('useApiQuery');
    expect(client).not.toContain("t('loading')");
    expect(client).not.toContain("t('load_failed')");
  });
});
