import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  savers: [] as Array<{ markSaved: ReturnType<typeof vi.fn> }>,
}));

vi.mock('@/lib/quiz-draft-saver', () => ({
  createDraftSaver: () => {
    const saver = {
      markSaved: vi.fn(),
      change: vi.fn(),
      leave: vi.fn(),
      stop: vi.fn(),
      resume: vi.fn(),
    };
    mocks.savers.push(saver);
    return saver;
  },
}));

import { useQuizDraftAutosave } from '@/hooks/use-quiz-draft-autosave';

function Probe(props: Parameters<typeof useQuizDraftAutosave>[0]) {
  useQuizDraftAutosave(props);
  return null;
}

const QUESTIONS = [
  { id: 'q-open', type: 'open' },
  { id: 'q-mcq', type: 'mcq' },
];

describe('useQuizDraftAutosave initialSaved', () => {
  it('marks the restored answers saved while the saver is created', () => {
    renderToStaticMarkup(
      createElement(Probe, {
        attemptId: 'a-1',
        questions: QUESTIONS,
        answers: { 'q-open': 'draft', 'q-mcq': 'o-1' },
        initialSaved: {
          questions: QUESTIONS,
          answers: { 'q-open': 'draft', 'q-mcq': 'o-1' },
        },
        onFailure: vi.fn(),
      }),
    );

    expect(mocks.savers).toHaveLength(1);
    expect(mocks.savers[0]?.markSaved).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        answers: [
          { questionId: 'q-open', textAnswer: 'draft' },
          { questionId: 'q-mcq', selectedAnswerId: 'o-1' },
        ],
      }),
    );
  });
});
