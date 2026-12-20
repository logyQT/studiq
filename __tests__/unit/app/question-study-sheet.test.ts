import type { Question, StudyReveal } from '@studiq/server/models/question.model';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { QuestionStudySheet } from '@/components/questions/study/question-study-sheet';

/** State order: reveal, keyShown, pending. */
const mount = vi.hoisted(() => ({ states: [] as unknown[], cursor: 0 }));

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useState: (initial: unknown) => {
    const index = mount.cursor++;
    return [index < mount.states.length ? mount.states[index] : initial, vi.fn()];
  },
}));

vi.mock('next-intl', () => ({
  useTranslations:
    (namespace: string) =>
    (key: string): string =>
      `${namespace}.${key}`,
}));

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const wrapper = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Button: wrapper,
    Sheet: wrapper,
    SheetContent: wrapper,
    SheetDescription: wrapper,
    SheetHeader: wrapper,
    SheetTitle: wrapper,
  };
});

function questionOf(type: Question['type']): Question {
  return {
    id: 'q-1',
    organization_id: null,
    created_by: 'teacher-1',
    type,
    content: 'dom',
    explanation: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    question_answers: [],
    topics: [],
  };
}

function renderSheet(type: Question['type'], reveal: StudyReveal): string {
  mount.cursor = 0;
  mount.states = [reveal, true, false];
  return renderToStaticMarkup(
    createElement(QuestionStudySheet, { question: questionOf(type), onClose: () => {} }),
  );
}

describe('QuestionStudySheet accepted spellings', () => {
  beforeEach(() => {
    mount.states = [];
    mount.cursor = 0;
  });

  it('shows the accepted spellings section for a spelling reveal', () => {
    const markup = renderSheet('spelling', {
      type: 'spelling',
      explanation: null,
      modelAnswer: null,
      correctOptionIds: [],
      acceptedAnswers: ['house', 'home'],
    });

    expect(markup).toContain('QuestionStudy.accepted_spellings');
    expect(markup).toContain('house, home');
  });

  it('does not show the accepted spellings section for an mcq reveal', () => {
    const markup = renderSheet('mcq', {
      type: 'mcq',
      explanation: 'Because A',
      modelAnswer: null,
      correctOptionIds: ['ans-1'],
      acceptedAnswers: ['krowa'],
    });

    expect(markup).not.toContain('QuestionStudy.accepted_spellings');
    expect(markup).not.toContain('krowa');
  });

  it('does not show the accepted spellings section for a true_false reveal', () => {
    const markup = renderSheet('true_false', {
      type: 'true_false',
      explanation: 'Because true',
      modelAnswer: null,
      correctOptionIds: ['ans-1'],
      acceptedAnswers: ['Prawda'],
    });

    expect(markup).not.toContain('QuestionStudy.accepted_spellings');
    expect(markup).not.toContain('Prawda');
  });
});
