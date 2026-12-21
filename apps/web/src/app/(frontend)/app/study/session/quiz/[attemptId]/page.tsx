'use client';

import { useQueryClient } from '@tanstack/react-query';
import { closestSpelling } from '@studiq/server/lib/spelling';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { QuestionMap } from '@/components/quiz/question-map';
import { questionCellState } from '@/components/quiz/question-map-helpers';
import { QuizQuestionView } from '@/components/quiz/quiz-question-view';
import { BackLink } from '@/components/shared/back-link';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { HeldNotice } from '@/components/shared/held-notice';
import { useQuizDraftAutosave } from '@/hooks/use-quiz-draft-autosave';
import { apiGet, apiPost } from '@/lib/api';
import { questionTypeLabelKey } from '@/lib/question-type-labels';
import { quizAttemptKeys } from '@/lib/query-keys';
import {
  type DraftQuestion,
  type QuizDraftAnswer,
  seedQuizAnswers,
  toSaveAnswersPayload,
} from '@/lib/quiz-draft';

interface Question extends DraftQuestion {
  content: string;
  question_answers: Array<{ id: string; content: string }>;
}

interface AttemptDetails {
  id: string;
  score: number;
  total_questions: number;
  completed_at: string | null;
  config: { feedbackMode?: 'standard' | 'immediate' } | null;
  questions: Question[];
  answers: Record<string, QuizDraftAnswer>;
  /** Verdicts of already checked answers, restored after a reload of immediate feedback. */
  checkedAnswers?: Record<string, CheckFeedback>;
  /** Items a published assessment holds right now; absent when none is held. */
  heldCount?: number;
  heldUntil?: string | null;
}

interface CheckFeedback {
  questionId: string;
  correct: boolean | null;
  correctOptionIds: string[];
  acceptedAnswers: string[];
  explanation: string | null;
  modelAnswer: string | null;
}

export default function QuizTakingPage() {
  const t = useTranslations('AppQuizTakingPage');
  const typeLabelOf = (type: string) => {
    const key = questionTypeLabelKey(type);
    return key ? t(key) : type.replace('_', ' ');
  };
  const params = useParams<{ attemptId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const attemptId = params.attemptId;

  const [attempt, setAttempt] = useState<AttemptDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentQ, setCurrentQ] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string | undefined>>({});
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<Record<string, CheckFeedback>>({});
  const [leftBehind, setLeftBehind] = useState<ReadonlySet<number>>(new Set());
  const headingRef = useRef<HTMLDivElement>(null);

  const draft = useQuizDraftAutosave({
    attemptId,
    questions: attempt?.questions,
    answers,
    onFailure: () => toast.error(t('save_failed')),
  });

  useEffect(() => {
    apiGet<AttemptDetails>(`/api/v1/quiz/${attemptId}`)
      .then((data) => {
        if (data.completed_at) {
          router.push(`/app/study/session/quiz/${attemptId}/review`);
          return undefined;
        }
        const seeded = seedQuizAnswers(data.questions, data.answers);
        setAnswers(seeded);
        setFeedback(data.checkedAnswers ?? {});
        // The server has this state already: only a change from it is saved.
        draft.markSaved(data.questions, seeded);
        setAttempt(data);
        setLoading(false);
        return undefined;
      })
      .catch(() => {
        toast.error(t('load_failed'));
        setLoading(false);
      });
  }, [attemptId, router, t, draft]);

  async function checkCurrentAnswer() {
    if (!attempt || !currentQuestion || checking) return;
    const [entry] = toSaveAnswersPayload([currentQuestion], answers);
    if (!entry || entry.skipped) return;
    setChecking(true);
    try {
      const result = await apiPost<CheckFeedback>(`/api/v1/quiz/${attemptId}/check`, {
        answer: entry,
      });
      setFeedback((previous) => ({ ...previous, [currentQuestion.id]: result }));
    } catch {
      toast.error(t('check_failed'));
    } finally {
      setChecking(false);
    }
  }

  async function submitQuiz() {
    if (!attempt || submitting) return;
    // A double click must not send the sheet twice: the server now completes an
    // attempt once (#1066), but the second request would still be refused and
    // its toast would race the review redirect.
    setSubmitting(true);

    // A queued autosave must not land (and 400/toast) after the redirect.
    draft.stop();

    // `open` questions carry free text; only mcq/true_false carry an option id.
    const quizAnswers = toSaveAnswersPayload(attempt.questions, answers);

    try {
      await apiPost(`/api/v1/quiz/${attemptId}`, { answers: quizAnswers });
      await queryClient.invalidateQueries({ queryKey: quizAttemptKeys.all });
      router.push(`/app/study/session/quiz/${attemptId}/review`);
    } catch {
      // Stay on the page so the student can retry, e.g. after a network failure.
      setSubmitting(false);
      draft.resume();
      toast.error(t('submit_failed'));
    }
  }

  if (loading) return <div className="flex justify-center py-12">{t('loading')}</div>;
  if (!attempt)
    return <EntityNotFound titleKey="quiz_not_found" descriptionKey="quiz_not_found_desc" />;

  const questions = attempt.questions;
  const currentQuestion = questions[currentQ];
  if (!currentQuestion && !attempt.heldCount) {
    return <EntityNotFound titleKey="quiz_not_found" descriptionKey="quiz_not_found_desc" />;
  }

  const blankCount = questions.filter((question) => !answers[question.id]?.trim()).length;
  const isImmediate = attempt.config?.feedbackMode === 'immediate';
  const currentFeedback = currentQuestion ? feedback[currentQuestion.id] : undefined;
  const correctLabels = currentQuestion
    ? currentQuestion.question_answers
        .filter((option) => currentFeedback?.correctOptionIds.includes(option.id))
        .map((option) => option.content)
    : [];
  const feedbackAnswerLine =
    currentQuestion && currentFeedback
      ? currentQuestion.type === 'spelling'
        ? currentFeedback.acceptedAnswers.length > 0
          ? t('correct_spelling', { answer: currentFeedback.acceptedAnswers.join(' / ') })
          : null
        : currentQuestion.type === 'open'
          ? currentFeedback.modelAnswer
            ? t('model_answer_is', { answer: currentFeedback.modelAnswer })
            : null
          : !currentFeedback.correct && correctLabels.length > 0
            ? t('correct_answer_is', { answer: correctLabels.join(', ') })
            : null
      : null;
  const spellingHint =
    currentQuestion?.type === 'spelling' && currentFeedback?.correct === false
      ? closestSpelling(answers[currentQuestion.id] ?? '', currentFeedback.acceptedAnswers)
      : null;

  function isAnswered(index: number): boolean {
    const question = questions[index];
    return question !== undefined && Boolean(answers[question.id]?.trim());
  }

  function goTo(index: number) {
    if (index < 0 || index >= questions.length || index === currentQ) return;
    const previous = currentQ;
    setLeftBehind((passed) => {
      const next = new Set(passed);
      if (isAnswered(previous)) next.delete(previous);
      else next.add(previous);
      return next;
    });
    setCurrentQ(index);
  }

  function selectAnswer(questionId: string, value: string) {
    setAnswers((previous) => ({ ...previous, [questionId]: value }));
    if (!value.trim()) return;
    const index = questions.findIndex((question) => question.id === questionId);
    if (index < 0) return;
    setLeftBehind((passed) => {
      if (!passed.has(index)) return passed;
      const next = new Set(passed);
      next.delete(index);
      return next;
    });
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">{t('title')}</h2>
        <BackLink href="/app/study/quiz" variant="outline" label={t('back')} />
      </div>
      <HeldNotice heldCount={attempt.heldCount ?? 0} heldUntil={attempt.heldUntil ?? null} />
      {currentQuestion && (
        <QuizQuestionView
          question={{
            stem: currentQuestion.content,
            options: currentQuestion.question_answers.map((answer) => ({
              id: answer.id,
              label: answer.content,
            })),
            selectedOptionId:
              currentQuestion.type === 'open' || currentQuestion.type === 'spelling'
                ? null
                : (answers[currentQuestion.id] ?? null),
            textAnswer:
              currentQuestion.type === 'open' || currentQuestion.type === 'spelling'
                ? (answers[currentQuestion.id] ?? '')
                : '',
            position: currentQ + 1,
            total: questions.length,
            type: currentQuestion.type,
          }}
          labels={{
            questionOf: t('question_of', { current: currentQ + 1, total: questions.length }),
            typeLabel: typeLabelOf(currentQuestion.type),
            submit: t('submit'),
            submitting: t('submitting'),
            answerPlaceholder: t('answer_placeholder'),
            check: t('check'),
            checking: t('checking'),
          }}
          headingRef={headingRef}
          tally={t('map_unanswered', { count: blankCount })}
          map={
            <QuestionMap
              total={questions.length}
              current={currentQ}
              stateOf={(index) => questionCellState(isAnswered(index), leftBehind.has(index))}
              onJump={goTo}
              labels={{
                mapLabel: t('map_label'),
                questionOf: (index) => t('map_question', { i: index + 1, total: questions.length }),
                stateAnswered: t('map_state_answered'),
                stateUnanswered: t('map_state_unanswered'),
                statePassed: t('map_state_passed'),
                stateCurrent: t('map_state_current'),
                legendPassed: t('map_legend_passed'),
                legendMore: t('map_legend_more'),
                more: t('map_more'),
                less: t('map_less'),
              }}
              headingRef={headingRef}
            />
          }
          submitting={submitting}
          checking={checking}
          checked={currentFeedback !== undefined}
          checkDisabled={!answers[currentQuestion.id]?.trim()}
          feedback={
            currentFeedback && (
              <output
                className={`block rounded-lg border p-3 text-sm ${
                  currentFeedback.correct === true
                    ? 'border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40'
                    : currentFeedback.correct === false
                      ? 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40'
                      : 'bg-muted'
                }`}
              >
                <p className="font-medium">
                  {currentFeedback.correct === true
                    ? t('feedback_correct')
                    : currentFeedback.correct === false
                      ? t('feedback_incorrect')
                      : t('feedback_self_check')}
                </p>
                {feedbackAnswerLine && <p className="mt-1">{feedbackAnswerLine}</p>}
                {spellingHint && (
                  <p className="mt-1">
                    {t('spelling_distance', {
                      answer: spellingHint.answer,
                      distance: spellingHint.distance,
                    })}
                  </p>
                )}
                {currentFeedback.explanation && (
                  <p className="mt-2 text-muted-foreground">{currentFeedback.explanation}</p>
                )}
              </output>
            )
          }
          onCheck={isImmediate ? () => void checkCurrentAnswer() : undefined}
          onSelectOption={(optionId) => selectAnswer(currentQuestion.id, optionId)}
          onTextChange={(text) => selectAnswer(currentQuestion.id, text)}
          onPrevious={() => goTo(currentQ - 1)}
          onNext={() => goTo(currentQ + 1)}
          onSubmit={() => void submitQuiz()}
        />
      )}
    </div>
  );
}
