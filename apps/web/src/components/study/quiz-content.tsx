'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Field,
  FieldContent,
  FieldGroup,
  FieldLabel,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Slider,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { History, ListChecks, Lock, Play, Plus, RotateCcw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { QUESTION_TYPES } from '@studiq/server/lib/question-types';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useOrgs } from '@/hooks/use-orgs';
import { apiPost } from '@/lib/api';
import { QUESTION_TYPE_LABEL_KEYS } from '@/lib/question-type-labels';
import { quizAttemptKeys, topicKeys } from '@/lib/query-keys';

interface QuizAttempt {
  id: string;
  /** `null` = results withheld by the assignment's „Pokaż wyniki” switch (#374). */
  score: number | null;
  total_questions: number;
  total_points: number | null;
  /** Questions that can be auto-graded (`type !== 'open'`) — the score denominator (#329). */
  gradable_questions: number;
  assignment_id: string | null;
  /** Durable marker: stays true after the assignment is deleted and nulls `assignment_id`. */
  is_assignment_attempt: boolean;
  config: {
    questionTypes?: string[];
    questionCount?: number;
    topicIds?: string[];
    feedbackMode?: 'standard' | 'immediate';
  } | null;
  started_at: string;
  completed_at: string | null;
}

type CompletedQuizAttempt = QuizAttempt & { completed_at: string };

const QUESTION_TYPE_OPTIONS = QUESTION_TYPES.map((value) => ({
  value,
  labelKey: QUESTION_TYPE_LABEL_KEYS[value],
}));

/** Radix `Select` cannot use an empty string, so „Wszystkie przedmioty” needs a sentinel. */
const ALL_TOPICS = '__all__';

export function QuizContent() {
  const t = useTranslations('AppFlashcardStudyPage');
  const tQuiz = useTranslations('AppQuizPage');
  const locale = useLocale();
  const router = useRouter();
  const queryClient = useQueryClient();
  const entitlement = useEntitlement();
  const hasAccess = entitlement('quiz');
  const { activeOrg, isPending: orgsPending } = useOrgs();

  const { data: attemptsData, isLoading: attemptsLoading } = useApiQuery<QuizAttempt[]>({
    queryKey: quizAttemptKeys.all,
    url: '/api/v1/quiz/attempts',
    staleTime: 0,
  });
  const attempts = attemptsData;

  const { data: topicsData } = useApiQuery<{ items: Array<{ id: string; name: string }> }>({
    queryKey: topicKeys.options(activeOrg?.id),
    url: '/api/v1/topics?limit=100',
    enabled: !orgsPending,
  });
  const topics = topicsData?.items ?? [];

  const [quizTypes, setQuizTypes] = useState<string[]>([]);
  const [quizCount, setQuizCount] = useState(10);
  const [quizTopicId, setQuizTopicId] = useState<string>(ALL_TOPICS);
  const [instantFeedback, setInstantFeedback] = useState(false);
  const [quizSubmitting, setQuizSubmitting] = useState(false);

  const inProgressAttempt = attempts?.find((a) => !a.completed_at) ?? null;

  // Practice attempts only: assignment attempts keep their own review entry point
  // under /app/assignments and score in points, not correct answers. The durable
  // marker is what classifies them — `assignment_id` is nulled when the
  // assignment is deleted, so it alone would turn the orphan into a practice
  // quiz (#1141, #657).
  const completedAttempts = (attempts ?? [])
    .filter((a): a is CompletedQuizAttempt => a.completed_at !== null && !a.is_assignment_attempt)
    .slice(0, 5);

  function toggleQuizType(type: string) {
    setQuizTypes((prev) =>
      prev.includes(type) ? prev.filter((quizType) => quizType !== type) : [...prev, type],
    );
  }

  async function handleGenerateQuiz() {
    setQuizSubmitting(true);
    try {
      const data = await apiPost<{ id: string }>('/api/v1/quiz/new', {
        ...(quizTypes.length > 0 ? { questionTypes: quizTypes } : {}),
        questionCount: quizCount,
        ...(quizTopicId !== ALL_TOPICS ? { topicIds: [quizTopicId] } : {}),
        ...(instantFeedback ? { feedbackMode: 'immediate' } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: quizAttemptKeys.all });
      router.push(`/app/study/session/quiz/${data.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('NOT_FOUND')) {
        toast.error(tQuiz('no_questions_found'));
      } else if (msg.includes('BAD_REQUEST')) {
        toast.error(tQuiz('not_enough_questions'));
      } else if (msg.includes('UNPROCESSABLE_ENTITY')) {
        toast.error(tQuiz('select_question_type'));
      } else {
        toast.error(tQuiz('generate_failed'));
      }
    } finally {
      setQuizSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-2xl font-bold">{tQuiz('title')}</h2>

      {inProgressAttempt && (
        <Card className="border-amber-200 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20">
          <CardContent className="flex items-center justify-between gap-4 py-4">
            <div className="min-w-0">
              <p className="font-semibold text-sm flex items-center gap-2">
                <RotateCcw className="size-4 text-amber-600 shrink-0" />
                {t('in_progress_quiz')}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">{t('in_progress_desc')}</p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                size="sm"
                onClick={() => router.push(`/app/study/session/quiz/${inProgressAttempt.id}`)}
              >
                <Play className="size-3.5" /> {t('continue_quiz')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => toast.info(t('abort_coming_soon'))}
              >
                <Trash2 className="size-3.5" /> {t('abort_quiz')}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {!attemptsLoading && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <History className="size-5" /> {t('recent_quizzes')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {completedAttempts.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                <p className="font-medium text-foreground">{t('no_history')}</p>
                <p className="mt-1">{t('no_history_desc')}</p>
              </div>
            ) : (
              <ul className="flex flex-col divide-y">
                {completedAttempts.map((attempt) => {
                  // Open answers are never auto-graded, so they must not sit in
                  // the denominator (an all-open attempt shows `-` instead of `0/0`).
                  const total = attempt.gradable_questions;
                  return (
                    <li
                      key={attempt.id}
                      className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
                    >
                      <span className="text-sm text-muted-foreground">
                        {new Date(attempt.completed_at).toLocaleDateString(locale)}
                      </span>
                      <div className="flex shrink-0 items-center gap-3">
                        <Badge variant="secondary">
                          {attempt.score !== null && total > 0 ? `${attempt.score}/${total}` : '-'}
                        </Badge>
                        <Button variant="outline" size="sm" asChild>
                          <Link href={`/app/study/session/quiz/${attempt.id}/review`}>
                            {tQuiz('review')}
                          </Link>
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      <div className="flex items-center justify-between">
        <p className="text-muted-foreground text-sm">{t('quiz_desc')}</p>
        <Link
          href="/app/stats/results"
          className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-4 transition-colors shrink-0"
        >
          {t('view_full_history')} &rarr;
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plus className="size-5" /> {t('new_quiz')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            {topics.length > 0 && (
              <Field orientation="vertical">
                <FieldLabel>{t('quiz_subject')}</FieldLabel>
                <FieldContent>
                  <Select value={quizTopicId} onValueChange={setQuizTopicId}>
                    <SelectTrigger className="w-full" aria-label={t('quiz_subject')}>
                      <SelectValue placeholder={t('quiz_subject_placeholder')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_TOPICS}>{t('quiz_subject_placeholder')}</SelectItem>
                      {topics.map((topic) => (
                        <SelectItem key={topic.id} value={topic.id}>
                          {topic.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>
            )}

            <Field orientation="vertical">
              <FieldLabel>{t('quiz_types')}</FieldLabel>
              <FieldContent>
                <div className="flex flex-wrap gap-3">
                  {QUESTION_TYPE_OPTIONS.map((opt) => (
                    <div key={opt.value} className="flex items-center gap-2">
                      <Checkbox
                        checked={quizTypes.includes(opt.value)}
                        onCheckedChange={() => toggleQuizType(opt.value)}
                        id={`quiz-type-${opt.value}`}
                      />
                      <Label htmlFor={`quiz-type-${opt.value}`}>{tQuiz(opt.labelKey)}</Label>
                    </div>
                  ))}
                </div>
              </FieldContent>
            </Field>

            <div className="flex items-start gap-3">
              <Checkbox
                id="quiz-instant-feedback"
                checked={instantFeedback}
                onCheckedChange={(checked) => setInstantFeedback(checked === true)}
              />
              <div className="space-y-1">
                <Label htmlFor="quiz-instant-feedback">{t('instant_feedback')}</Label>
                <p className="text-xs text-muted-foreground">{t('instant_feedback_desc')}</p>
              </div>
            </div>

            <Field orientation="vertical">
              <FieldLabel>{t('quiz_count')}</FieldLabel>
              <FieldContent>
                <div className="flex items-center gap-4">
                  <Slider
                    value={[quizCount]}
                    onValueChange={([v]) => {
                      if (v !== undefined) setQuizCount(v);
                    }}
                    min={1}
                    max={50}
                    step={1}
                    className="flex-1"
                  />
                  <Input
                    type="number"
                    min={1}
                    max={50}
                    value={quizCount}
                    onChange={(e) =>
                      setQuizCount(Math.max(1, Math.min(50, parseInt(e.target.value, 10) || 1)))
                    }
                    className="w-16 text-center"
                    onFocus={(e) => e.target.select()}
                  />
                </div>
              </FieldContent>
            </Field>
          </FieldGroup>

          <Button
            className="mt-6 w-full"
            disabled={!hasAccess || quizSubmitting || quizTypes.length === 0}
            onClick={
              hasAccess
                ? handleGenerateQuiz
                : () => router.push('/checkout?plan_id=student_premium')
            }
          >
            {hasAccess ? (
              <>
                <ListChecks data-icon="inline-start" /> {t('generate_quiz')}
              </>
            ) : (
              <>
                <Lock className="size-3" /> Upgrade
              </>
            )}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
