import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ReviewAssignmentPage from '@/app/(frontend)/app/assignments/[id]/review/page';
import StudentGradingClient from '@/app/(frontend)/edu/assignments/[id]/results/[studentId]/grading-client';
import PerQuestionGradingClient from '@/app/(frontend)/edu/assignments/[id]/results/question/[qId]/per-question-client';

const state = vi.hoisted(() => {
  const params: Record<string, string> = {};
  const query = new Map<string, unknown>();
  const perQuestion: Record<string, unknown> | undefined = undefined;
  return { params, query, perQuestion };
});

vi.mock('next/navigation', () => ({
  useParams: () => state.params,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('next-intl', () => ({
  useTranslations:
    (namespace: string) =>
    (key: string, values?: Record<string, unknown>): string =>
      values ? `${namespace}.${key}:${JSON.stringify(values)}` : `${namespace}.${key}`,
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: ({ url }: { url: string }) => ({
    data: state.query.get(url),
    isLoading: false,
    error: null,
    isFetching: false,
  }),
}));

vi.mock('@/hooks/use-breadcrumbs', () => ({
  useBreadcrumbLabel: () => {},
}));

vi.mock('@/hooks/use-assignment-breadcrumb', () => ({
  useAssignmentBreadcrumb: () => {},
}));

vi.mock('@/hooks/use-grade-mutation', () => ({
  useGradeAnswerMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock('@/components/assignments/grading-navigation', () => ({
  GradingNavigation: () => null,
  GradingShortcutsPanel: () => null,
  focusSheetTitle: () => {},
  SHEET_TITLE_DESCRIPTION_ID: 'grading-position',
}));

vi.mock('@/hooks/use-grading-actions', () => ({
  usePerQuestionGrading: () => state.perQuestion,
}));

function spellingQuestion(id: string, answers: Array<{ id: string; content: string }>) {
  return {
    id,
    content: 'dom',
    type: 'spelling',
    explanation: null,
    question_answers: answers.map((answer) => ({ ...answer, is_correct: true })),
  };
}

describe('spelling distance hints on result pages', () => {
  beforeEach(() => {
    state.params = {};
    state.query = new Map();
    state.perQuestion = undefined;
  });

  it('shows the distance only on the incorrect spelling item in the assignment review', () => {
    state.params = { id: 'assignment-1' };
    state.query.set('/api/v1/assignments/assignment-1', {
      title: 'Spelling test',
      show_results: true,
    });
    state.query.set('/api/v1/assignments/assignment-1/review', {
      assignmentId: 'assignment-1',
      attemptId: 'attempt-1',
      completedAt: '2026-12-19T10:00:00.000Z',
      score: { earned: 1, possible: 2 },
      ungradedCount: 0,
      attempts: [],
      items: [
        {
          itemId: 'q-wrong',
          type: 'spelling',
          content: 'dom',
          options: [
            { id: 'o-1', content: 'dom', isCorrect: true },
            { id: 'o-2', content: 'domowy', isCorrect: true },
          ],
          explanation: null,
          modelAnswer: null,
          graded: true,
          correct: false,
          selectedOptionId: null,
          textAnswer: 'dam',
          teacherPoints: null,
          teacherFeedback: null,
        },
        {
          itemId: 'q-right',
          type: 'spelling',
          content: 'dom',
          options: [{ id: 'o-1', content: 'dom', isCorrect: true }],
          explanation: null,
          modelAnswer: null,
          graded: true,
          correct: true,
          selectedOptionId: null,
          textAnswer: 'dom',
          teacherPoints: null,
          teacherFeedback: null,
        },
      ],
    });

    const markup = renderToStaticMarkup(createElement(ReviewAssignmentPage));

    expect(markup).toContain(
      'AppAssignmentReviewPage.spelling_distance:{&quot;level&quot;:&quot;almost&quot;,&quot;answer&quot;:&quot;dom&quot;}',
    );
    expect(markup.match(/AppAssignmentReviewPage\.spelling_distance/g)).toHaveLength(1);
  });

  it('shows the distance only on the incorrect spelling answer in attempt grading', () => {
    state.params = { id: 'assignment-1', studentId: 'attempt-1' };
    const answers = [
      { id: 'o-1', content: 'dom' },
      { id: 'o-2', content: 'domowy' },
    ];
    state.query.set('/api/v1/teacher/assignments/assignment-1/results/attempt-1', {
      id: 'attempt-1',
      user_id: 'student-1',
      score: 1,
      total_questions: 2,
      total_points: 2,
      graded: true,
      assignment_answer_images: [],
      quiz_attempt_questions: [
        {
          question_id: 'q-wrong',
          order_index: 0,
          max_points: 1,
          question: spellingQuestion('q-wrong', answers),
        },
        {
          question_id: 'q-right',
          order_index: 1,
          max_points: 1,
          question: spellingQuestion('q-right', answers),
        },
      ],
      quiz_answers: [
        {
          id: 'a-1',
          question_id: 'q-wrong',
          selected_option_id: null,
          text_answer: 'dam',
          is_correct: false,
          teacher_points: null,
          teacher_feedback: null,
        },
        {
          id: 'a-2',
          question_id: 'q-right',
          selected_option_id: null,
          text_answer: 'dom',
          is_correct: true,
          teacher_points: null,
          teacher_feedback: null,
        },
      ],
    });

    const markup = renderToStaticMarkup(createElement(StudentGradingClient));

    expect(markup).toContain(
      'EduGradingPage.spelling_distance:{&quot;level&quot;:&quot;almost&quot;,&quot;answer&quot;:&quot;dom&quot;}',
    );
    expect(markup.match(/EduGradingPage\.spelling_distance/g)).toHaveLength(1);
  });

  it('renders the server distance hint on the per-question grading page', () => {
    state.params = { id: 'assignment-1', qId: 'q-spell' };
    state.perQuestion = {
      resultsQuery: { isLoading: false },
      autoGradedItemIds: ['q-spell'],
      gradeMutation: { isPending: false, mutateAsync: vi.fn() },
      attempts: [
        {
          id: 'attempt-1',
          user_id: 'student-1',
          completed_at: '2026-12-19T10:00:00.000Z',
          user: { id: 'student-1', full_name: 'Student One' },
          assignment_answer_images: [],
          quiz_answers: [
            {
              question_id: 'q-spell',
              text_answer: 'dam',
              spelling_closeness: 'almost',
              closest_spelling: 'dom',
              teacher_points: null,
              teacher_feedback: null,
            },
          ],
        },
        {
          id: 'attempt-2',
          user_id: 'student-2',
          completed_at: '2026-12-19T10:00:00.000Z',
          user: { id: 'student-2', full_name: 'Student Two' },
          assignment_answer_images: [],
          quiz_answers: [
            {
              question_id: 'q-spell',
              text_answer: 'dom',
              teacher_points: null,
              teacher_feedback: null,
            },
          ],
        },
      ],
    };

    const markup = renderToStaticMarkup(createElement(PerQuestionGradingClient));

    expect(markup).toContain(
      'EduPerQuestionGradingPage.spelling_distance:{&quot;level&quot;:&quot;almost&quot;,&quot;answer&quot;:&quot;dom&quot;}',
    );
    expect(markup.match(/EduPerQuestionGradingPage\.spelling_distance/g)).toHaveLength(1);
  });
});
