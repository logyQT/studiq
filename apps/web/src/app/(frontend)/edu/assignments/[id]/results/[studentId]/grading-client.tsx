'use client';

import { closestSpelling } from '@studiq/server/lib/spelling';
import { Button, Input, Label, Textarea } from '@studiq/ui';
import { Check, ImageIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  focusSheetTitle,
  GradingNavigation,
  GradingShortcutsPanel,
  SHEET_TITLE_DESCRIPTION_ID,
} from '@/components/assignments/grading-navigation';
import { BackLink } from '@/components/shared/back-link';
import { useApiQuery } from '@/hooks/use-api';
import { useAssignmentBreadcrumb } from '@/hooks/use-assignment-breadcrumb';
import { useGradeAnswerMutation } from '@/hooks/use-grade-mutation';
import {
  type GradeDraft,
  exceedsGradeMax,
  parseGradePoints,
  resolveGradeDraft,
} from '@/lib/grading';
import { questionTypeMessageKey } from '@/lib/stats';
import { assignmentKeys } from '@/lib/query-keys';

interface StudentAnswers {
  id: string;
  user_id: string;
  score: number;
  total_questions: number;
  total_points: number | null;
  /** Derived from the served items (#1069): nothing left for a teacher to grade. */
  graded: boolean;
  quiz_attempt_questions: Array<{
    question_id: string;
    order_index: number;
    /** Null when the question is no longer part of the assignment. */
    max_points: number | null;
    question: {
      id: string;
      content: string;
      type: string;
      explanation: string | null;
      model_answer?: string | null;
      question_answers: Array<{
        id: string;
        content: string;
        is_correct: boolean;
      }>;
    };
  }>;
  quiz_answers: Array<{
    id: string;
    question_id: string;
    selected_option_id: string | null;
    text_answer: string | null;
    is_correct: boolean;
    teacher_points: number | null;
    teacher_feedback: string | null;
  }>;
  assignment_answer_images: Array<{
    id: string;
    question_id: string;
    image_url: string;
  }>;
}

/**
 * One sheet per attempt. The drafts are keyed by question, and every attempt shares the
 * questions, so a move to another attempt must start with empty state (#1354).
 */
export default function StudentGradingClient() {
  const { studentId } = useParams<{ studentId: string }>();
  return <GradingSheet key={studentId} />;
}

function GradingSheet() {
  // The folder segment is `[studentId]`; the value it carries is the attempt id (#1062).
  const { id, studentId } = useParams<{ id: string; studentId: string }>();
  const t = useTranslations('EduGradingPage');
  const tc = useTranslations('Common');
  const [grades, setGrades] = useState<Record<string, Partial<GradeDraft>>>({});

  const { data: attempt, isLoading } = useApiQuery<StudentAnswers>({
    queryKey: assignmentKeys.attemptResults(id, studentId),
    url: `/api/v1/teacher/assignments/${id}/results/${studentId}`,
  });

  useAssignmentBreadcrumb(id);

  const gradeMutation = useGradeAnswerMutation(id, t('grade_failed'));

  const getGrade = (questionId: string) =>
    resolveGradeDraft(
      attempt?.quiz_answers.find((a) => a.question_id === questionId),
      grades[questionId],
    );

  const setGrade = (questionId: string, field: 'points' | 'feedback', value: string) => {
    setGrades((prev) => ({
      ...prev,
      [questionId]: { ...prev[questionId], [field]: value },
    }));
  };

  const handleGrade = async (questionId: string, maxPoints: number | null) => {
    const g = getGrade(questionId);
    const points = parseGradePoints(g.points);
    if (points === null || exceedsGradeMax(points, maxPoints)) return;
    try {
      await gradeMutation.mutateAsync({
        attemptId: studentId,
        questionId,
        points,
        feedback: g.feedback,
      });
    } catch {
      // Handled via gradeMutation.onError
    }
  };

  const getImages = (questionId: string) => {
    return attempt?.assignment_answer_images.filter((img) => img.question_id === questionId) ?? [];
  };

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-32 bg-muted animate-pulse rounded-lg" />
        ))}
      </div>
    );
  }

  if (!attempt) {
    return <div className="p-6 text-center text-muted-foreground">{t('not_found')}</div>;
  }

  return (
    <div className="p-6 space-y-6 max-w-4xl">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <BackLink href={`/edu/assignments/${id}/results`} label={t('back')} />
      </div>

      <GradingNavigation assignmentId={id} attemptId={studentId} />

      <div className="flex items-center justify-between">
        <div>
          <h1
            ref={focusSheetTitle}
            tabIndex={-1}
            aria-describedby={SHEET_TITLE_DESCRIPTION_ID}
            className="text-2xl font-bold tracking-tight"
          >
            {t('title')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t('score', {
              earned: attempt.score,
              // `0` is a real denominator (a sheet of ungraded open items, R16); only a missing
              // value falls back to the question count.
              total: attempt.total_points ?? attempt.total_questions,
            })}
            {attempt.graded && ` ${t('graded')}`}
          </p>
        </div>
      </div>

      <div className="space-y-6">
        {attempt.quiz_attempt_questions
          .toSorted((a, b) => a.order_index - b.order_index)
          .map((aq) => {
            const studentAnswer = attempt.quiz_answers.find(
              (a) => a.question_id === aq.question_id,
            );
            const images = getImages(aq.question_id);
            const isAutoGraded =
              aq.question.type === 'mcq' ||
              aq.question.type === 'true_false' ||
              aq.question.type === 'spelling';
            const options = aq.question.question_answers;
            const selectedOption = options.find((o) => o.id === studentAnswer?.selected_option_id);
            const correctOptions = options.filter((o) => o.is_correct);
            const spellingHint =
              aq.question.type === 'spelling' &&
              studentAnswer?.is_correct === false &&
              studentAnswer.text_answer
                ? closestSpelling(
                    studentAnswer.text_answer,
                    correctOptions.map((o) => o.content),
                  )
                : null;
            const grade = getGrade(aq.question_id);
            const parsedPoints = parseGradePoints(grade.points);
            const tooBig = exceedsGradeMax(parsedPoints, aq.max_points);
            // A question removed from the assignment has no known maximum; the
            // server rejects it with 404, so keep it read-only here (#169).
            const isGradable = aq.max_points != null;
            const isValidPoints = isGradable && parsedPoints !== null && !tooBig;

            return (
              <div key={aq.question_id} className="rounded-lg border p-4 space-y-3">
                <div className="flex items-start justify-between">
                  <div className="space-y-1 min-w-0 flex-1">
                    <p className="font-medium">{aq.question.content}</p>
                    <div className="flex items-center gap-2">
                      <span className="text-xs bg-muted px-1.5 py-0.5 rounded">
                        {tc(questionTypeMessageKey(aq.question.type))}
                      </span>
                      {isAutoGraded && (
                        <span
                          className={`text-xs font-medium ${
                            studentAnswer?.is_correct ? 'text-green-600' : 'text-red-600'
                          }`}
                        >
                          {studentAnswer?.is_correct ? t('correct') : t('incorrect')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {isAutoGraded && (
                  <div className="text-sm space-y-1">
                    <p className="text-muted-foreground">
                      {t('selected_answer', {
                        answer:
                          aq.question.type === 'spelling'
                            ? (studentAnswer?.text_answer ?? t('no_answer'))
                            : (selectedOption?.content ?? t('no_answer')),
                      })}
                    </p>
                    <p className="text-muted-foreground">
                      {t('correct_answer', {
                        answer: correctOptions.map((o) => o.content).join(', ') || t('no_answer'),
                      })}
                    </p>
                    {spellingHint && (
                      <p className="text-muted-foreground">
                        {t('spelling_distance', {
                          answer: spellingHint.answer,
                          distance: spellingHint.distance,
                        })}
                      </p>
                    )}
                  </div>
                )}

                {aq.question.explanation && (
                  <p className="text-xs text-muted-foreground bg-muted/50 p-2 rounded">
                    {t('explanation', { text: aq.question.explanation })}
                  </p>
                )}

                {/* An open item has no key to explain, so the grader reads the model answer
                    instead (#1173, R16). */}
                {!isAutoGraded && aq.question.model_answer && (
                  <p className="text-xs text-muted-foreground bg-muted/50 p-2 rounded">
                    {t('model_answer', { text: aq.question.model_answer })}
                  </p>
                )}

                {!isAutoGraded && (
                  <div className="space-y-3">
                    <p className="text-sm whitespace-pre-wrap break-words">
                      {t('text_answer', { text: studentAnswer?.text_answer || t('no_answer') })}
                    </p>
                    {images.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {images.map((img) => (
                          <a key={img.id} href={img.image_url} target="_blank" rel="noreferrer">
                            <div className="flex items-center gap-1 text-xs text-primary hover:underline">
                              <ImageIcon className="w-3 h-3" />
                              {t('view_image')}
                            </div>
                          </a>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label>
                          {aq.max_points == null
                            ? t('points')
                            : t('points_range', { max: aq.max_points })}
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          max={aq.max_points ?? undefined}
                          step={1}
                          placeholder="0"
                          value={grade.points}
                          disabled={!isGradable}
                          aria-invalid={tooBig}
                          onChange={(e) => setGrade(aq.question_id, 'points', e.target.value)}
                        />
                        {tooBig && (
                          <p className="text-xs text-destructive">
                            {t('points_too_big', { max: aq.max_points ?? 0 })}
                          </p>
                        )}
                      </div>
                      <div className="space-y-2">
                        <Label>{t('feedback')}</Label>
                        <Textarea
                          placeholder={t('feedback_placeholder')}
                          value={grade.feedback}
                          onChange={(e) => setGrade(aq.question_id, 'feedback', e.target.value)}
                        />
                      </div>
                    </div>

                    <Button
                      size="sm"
                      onClick={() => handleGrade(aq.question_id, aq.max_points)}
                      disabled={gradeMutation.isPending || !isValidPoints}
                    >
                      <Check className="w-3 h-3 mr-1" />
                      {gradeMutation.isPending ? t('saving') : t('save')}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
      </div>

      <GradingShortcutsPanel assignmentId={id} attemptId={studentId} />
    </div>
  );
}
