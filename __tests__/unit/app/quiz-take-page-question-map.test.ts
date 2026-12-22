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
      key === 'map_unanswered' && values
        ? `${namespace}.${key}:${String(values.count)}`
        : `${namespace}.${key}`,
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/hooks/use-quiz-draft-autosave', () => ({
  useQuizDraftAutosave: () => ({ markSaved: vi.fn(), stop: vi.fn(), resume: vi.fn() }),
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ data: undefined }) }));

function loadedAttempt(): Record<string, unknown> {
  return {
    id: 'a-1',
    score: 0,
    total_questions: 4,
    completed_at: null,
    questions: [
      {
        id: 'q-1',
        content: 'Stem 1',
        type: 'mcq',
        question_answers: [{ id: 'q-1-a', content: 'Option 1' }],
      },
      { id: 'q-2', content: 'Stem 2', type: 'open', question_answers: [] },
      {
        id: 'q-3',
        content: 'Stem 3',
        type: 'mcq',
        question_answers: [{ id: 'q-3-a', content: 'Option 3' }],
      },
      { id: 'q-4', content: 'Stem 4', type: 'true_false', question_answers: [] },
    ],
    answers: {},
  };
}

function renderPage(): string {
  mount.cursor = 0;
  mount.effects.length = 0;
  mount.states = [0, { 'q-1': 'q-1-a', 'q-2': '   ' }, false, false, {}, new Set([2])];
  return renderToStaticMarkup(
    createElement(QuizTakingClient, {
      attemptId: 'a-1',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the fixture builds the same detail shape the loader passes
      initialAttempt: loadedAttempt() as never,
    }),
  );
}

describe('quiz take page question map', () => {
  beforeEach(() => {
    mount.states = [];
    mount.cursor = 0;
    mount.effects = [];
  });

  it('renders the question map instead of the progress bar', () => {
    const markup = renderPage();

    expect(markup).toContain('<fieldset');
    expect(markup).toContain('aria-label="AppQuizTakingPage.map_label"');
    expect(markup).not.toContain('role="progressbar"');
    expect(markup.match(/aria-current="step"/g) ?? []).toHaveLength(1);
  });

  it('counts every blank question, including whitespace answers and left-behind ones', () => {
    const markup = renderPage();

    expect(markup).toContain('AppQuizTakingPage.map_unanswered:3');
  });
});
