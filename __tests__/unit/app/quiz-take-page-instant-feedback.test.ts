import { createElement, type EffectCallback } from 'react';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import QuizTakingClient from '@/app/(frontend)/app/study/session/quiz/[attemptId]/quiz-taking-client';

const mount = vi.hoisted(() => ({
  states: [] as unknown[],
  cursor: 0,
  effects: [] as EffectCallback[],
}));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useState: (initial: unknown) => {
    const index = mount.cursor++;
    return [index < mount.states.length ? mount.states[index] : initial, vi.fn()];
  },
  useEffect: (run: EffectCallback) => {
    mount.effects.push(run);
  },
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ attemptId: 'a-1' }),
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
  useQuizDraftAutosave: () => ({ markSaved: vi.fn(), stop: vi.fn(), resume: vi.fn() }),
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ data: undefined }) }));

const loadedAttempt = {
  id: 'a-1',
  score: 0,
  total_questions: 1,
  completed_at: null,
  config: { feedbackMode: 'immediate' },
  questions: [
    {
      id: 'q-spell',
      content: 'dom',
      type: 'spelling',
      question_answers: [],
    },
  ],
  answers: {},
};

/** State order: currentQ, answers, submitting, checking, feedback, leftBehind. */
function renderPage(
  feedback: Record<string, unknown> = {},
  overrides: {
    attempt?: Record<string, unknown>;
    answers?: Record<string, string>;
    currentQ?: number;
  } = {},
): string {
  mount.cursor = 0;
  mount.effects.length = 0;
  mount.states = [
    overrides.currentQ ?? 0,
    overrides.answers ?? { 'q-spell': 'hous' },
    false,
    false,
    feedback,
    new Set<number>(),
  ];
  return renderToStaticMarkup(
    createElement(QuizTakingClient, {
      attemptId: 'a-1',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the fixture builds the same detail shape the loader passes
      initialAttempt: (overrides.attempt ?? loadedAttempt) as never,
    }),
  );
}

describe('quiz take page with instant feedback', () => {
  beforeEach(() => {
    mount.states = [];
    mount.cursor = 0;
    mount.effects = [];
  });

  it('asks to check the spelling answer before the quiz can be submitted', () => {
    const markup = renderPage();

    expect(markup).toContain('<input');
    expect(markup).toContain('AppQuizTakingPage.check');
    expect(markup).not.toContain('AppQuizTakingPage.submit');
  });

  it('shows the verdict and accepted spelling, locks the answer and offers submit on the last question', () => {
    const markup = renderPage({
      'q-spell': {
        questionId: 'q-spell',
        correct: false,
        correctOptionIds: [],
        acceptedAnswers: ['house', 'home'],
        explanation: 'house is the English word for dom.',
        modelAnswer: null,
      },
    });

    expect(markup).toContain('SpellingFeedback.verdict_almost');
    expect(markup).toContain('SpellingFeedback.yours');
    expect(markup).toContain('SpellingFeedback.correct');
    expect(markup).toContain('>e<');
    expect(markup).toContain('house is the English word for dom.');
    expect(markup).toContain('disabled=""');
    expect(markup).toContain('AppQuizTakingPage.submit');
    expect(markup).not.toContain('AppQuizTakingPage.check');
    expect(markup).not.toContain('AppQuizTakingPage.correct_spelling');
    expect(markup).not.toContain('AppQuizTakingPage.feedback_incorrect');
  });

  it('shows the clean confirmation row when the checked spelling is correct', () => {
    const markup = renderPage(
      {
        'q-spell': {
          questionId: 'q-spell',
          correct: true,
          correctOptionIds: [],
          acceptedAnswers: ['house'],
          explanation: null,
          modelAnswer: null,
        },
      },
      { answers: { 'q-spell': 'house' } },
    );

    expect(markup).toContain('SpellingFeedback.verdict_correct');
    expect(markup).toContain('house');
    expect(markup).not.toContain('SpellingFeedback.yours');
    expect(markup).not.toContain('AppQuizTakingPage.feedback_correct');
  });

  it('offers submit instead of a disabled check for a blank last question', () => {
    const markup = renderPage({}, { answers: {} });

    expect(markup).toContain('AppQuizTakingPage.submit');
    expect(markup).not.toContain('AppQuizTakingPage.check');
    expect(markup).not.toMatch(/<button[^>]*disabled=""[^>]*>AppQuizTakingPage\.submit/);
  });

  it('offers next after feedback on a non-last question', () => {
    const twoQuestionAttempt = {
      ...loadedAttempt,
      total_questions: 2,
      questions: [
        { id: 'q-1', content: 'Q1', type: 'mcq', question_answers: [{ id: 'o-1', content: 'A' }] },
        { id: 'q-spell', content: 'dom', type: 'spelling', question_answers: [] },
      ],
    };
    const markup = renderPage(
      {
        'q-1': {
          questionId: 'q-1',
          correct: true,
          correctOptionIds: ['o-1'],
          acceptedAnswers: [],
          explanation: 'because',
          modelAnswer: null,
        },
      },
      { attempt: twoQuestionAttempt, currentQ: 0, answers: { 'q-1': 'o-1' } },
    );

    expect(markup).toContain('Common.common_next');
    expect(markup).not.toContain('AppQuizTakingPage.check');
    expect(markup).toContain('AppQuizTakingPage.feedback_correct');
  });
});
