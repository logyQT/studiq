import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock('@/lib/quiz-taking', () => ({ loadQuizTakingAttempt: mocks.load }));
vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  useParams: () => ({ attemptId: 'a-1' }),
  useRouter: () => ({ push: vi.fn() }),
}));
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
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ data: undefined }) }));

import QuizTakingPage, {
  unstable_dynamicStaleTime,
} from '@/app/(frontend)/app/study/session/quiz/[attemptId]/page';

const ATTEMPT = {
  id: 'a-1',
  score: 0,
  total_questions: 2,
  completed_at: null,
  config: null,
  questions: [
    {
      id: 'q-1',
      content: 'What is the capital of Poland?',
      type: 'mcq',
      question_answers: [
        { id: 'o-1', content: 'Warsaw' },
        { id: 'o-2', content: 'Krakow' },
      ],
    },
    {
      id: 'q-2',
      content: 'Type the verb.',
      type: 'open',
      question_answers: [],
    },
  ],
  answers: {},
};

function page() {
  return QuizTakingPage({ params: Promise.resolve({ attemptId: 'a-1' }) });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('server quiz taking page', () => {
  it('opts out of the client router cache so saved drafts are read on every navigation', () => {
    expect(unstable_dynamicStaleTime).toBe(0);
  });

  it('renders the question card from the server-loaded attempt', async () => {
    mocks.load.mockResolvedValue({ kind: 'attempt', attempt: ATTEMPT });

    const markup = renderToStaticMarkup(await page());

    expect(mocks.load).toHaveBeenCalledWith('a-1');
    expect(markup).toContain('What is the capital of Poland?');
    expect(markup).toContain('Warsaw');
    expect(markup).toContain('AppQuizTakingPage.type_mcq');
    expect(markup).toContain('AppQuizTakingPage.question_of');
    expect(markup).not.toContain('AppQuizTakingPage.loading');
    expect(markup).not.toContain('EntityNotFound.quiz_not_found');
  });

  it('redirects a completed attempt to its review route on the server', async () => {
    mocks.load.mockResolvedValue({ kind: 'completed' });

    await expect(page()).rejects.toThrow('NEXT_REDIRECT /app/study/session/quiz/a-1/review');
    expect(mocks.redirect).toHaveBeenCalledWith('/app/study/session/quiz/a-1/review');
  });

  it('renders the not-found card for an unknown or unreadable attempt', async () => {
    mocks.load.mockResolvedValue({ kind: 'not_found' });

    const markup = renderToStaticMarkup(await page());

    expect(markup).toContain('EntityNotFound.quiz_not_found');
    expect(markup).not.toContain('What is the capital of Poland?');
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
