import { createElement, type EffectCallback } from 'react';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import QuizTakingClient from '@/app/(frontend)/app/study/session/quiz/[attemptId]/quiz-taking-client';

/**
 * #1595 — a running practice attempt can hold every item it was served. The take page used to
 * answer an empty `questions` list with "Quiz not found", which hid the one fact the student
 * needs: the assessment holds the items and they come back. The guard is `!currentQuestion &&
 * !attempt.heldCount`; without a test, dropping the held half leaves the suite green.
 *
 * The suite has no DOM, so the client state is handed to `useState` in call order (the page's own
 * hooks run before any child renders) and effects stay unrun: this pins the render branch only.
 */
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
// A namespace-qualified key keeps the assertion on the branch, not on the copy.
vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: (namespace: string) => (key: string) => `${namespace}.${key}`,
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/hooks/use-quiz-draft-autosave', () => ({
  useQuizDraftAutosave: () => ({ markSaved: vi.fn(), stop: vi.fn(), resume: vi.fn() }),
}));
// The not-found card resolves its recovery link from the caller's permissions.
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ data: undefined }) }));

const NOT_FOUND = 'EntityNotFound.quiz_not_found';
const HELD_NOTICE = 'data-testid="held-notice"';
const HEADER_TITLE = 'AppQuizTakingPage.title';
const HEADER_BACK = 'AppQuizTakingPage.back';
const QUIZ_LIST_HREF = 'href="/app/study/quiz"';

function attempt(heldCount?: number): Record<string, unknown> {
  return {
    id: 'a-1',
    score: 0,
    total_questions: 2,
    completed_at: null,
    // Every served item is held, so the payload carries no question to render.
    questions: [],
    answers: {},
    ...(heldCount === undefined ? {} : { heldCount, heldUntil: null }),
  };
}

/** Render the client from its server attempt, with the given attempt as its prop. */
function renderPage(loaded: Record<string, unknown>): string {
  mount.cursor = 0;
  mount.effects.length = 0;
  mount.states = [0, {}, false, false, {}, new Set<number>()];
  return renderToStaticMarkup(
    createElement(QuizTakingClient, {
      attemptId: 'a-1',
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the fixture builds the same detail shape the loader passes
      initialAttempt: loaded as never,
    }),
  );
}

/** An attempt that still serves `count` questions, with `heldCount` items withheld. */
function servedAttempt(count: number, heldCount?: number): Record<string, unknown> {
  return {
    ...attempt(heldCount),
    total_questions: count + (heldCount ?? 0),
    questions: Array.from({ length: count }, (_, index) => ({
      id: `q-${index + 1}`,
      content: `Stem ${index + 1}`,
      type: 'mcq',
      question_answers: [{ id: `q-${index + 1}-a`, content: `Option ${index + 1}` }],
    })),
  };
}

describe('quiz take page with an empty question list (#1595)', () => {
  beforeEach(() => {
    mount.states = [];
    mount.cursor = 0;
    mount.effects = [];
  });

  it('shows the held notice instead of not-found when every item is held', () => {
    const markup = renderPage(attempt(2));

    expect(markup).toContain(HELD_NOTICE);
    expect(markup).toContain('HeldNotice.held_notice_released');
    expect(markup).not.toContain(NOT_FOUND);
  });

  it('shows not-found when the attempt has no questions and nothing is held', () => {
    const markup = renderPage(attempt());

    expect(markup).toContain(NOT_FOUND);
    expect(markup).not.toContain(HELD_NOTICE);
  });
});

/**
 * #1609 — with every item held the page used to render the notice alone: no title and no way
 * back. The header is the review page's, above the notice, and it is part of the loaded view in
 * every state; only the notice and the question body change.
 */
describe('quiz take page header (#1609)', () => {
  beforeEach(() => {
    mount.states = [];
    mount.cursor = 0;
    mount.effects = [];
  });

  it('puts the title and the back link above the held notice when every item is held', () => {
    const markup = renderPage(attempt(2));

    expect(markup).toContain(HEADER_TITLE);
    expect(markup).toContain(HEADER_BACK);
    expect(markup).toContain(QUIZ_LIST_HREF);
    expect(markup.indexOf(HEADER_TITLE)).toBeGreaterThanOrEqual(0);
    expect(markup.indexOf(HEADER_TITLE)).toBeLessThan(markup.indexOf(HELD_NOTICE));
  });

  it('renders the same header while a live question is shown', () => {
    const markup = renderPage(servedAttempt(2));

    expect(markup).toContain(HEADER_TITLE);
    expect(markup).toContain(HEADER_BACK);
    expect(markup).toContain(QUIZ_LIST_HREF);
    expect(markup).toContain('Stem 1');
    expect(markup).not.toContain(HELD_NOTICE);
  });

  it('keeps the notice and the question view when only some items are held', () => {
    const markup = renderPage(servedAttempt(2, 1));

    expect(markup).toContain(HEADER_TITLE);
    expect(markup).toContain(HELD_NOTICE);
    expect(markup).toContain('Stem 1');
  });
});
