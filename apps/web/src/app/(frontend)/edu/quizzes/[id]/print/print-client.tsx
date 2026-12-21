'use client';

import { Button, Card, CardContent, CardHeader, Label, Switch } from '@studiq/ui';
import { Printer } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BackLink } from '@/components/shared/back-link';
import { ErrorState } from '@/components/shared/empty-state';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { type PrintSettings, usePrintSettings } from '@/hooks/use-print-settings';
import { detailState } from '@/lib/detail-state';
import { quizKeys } from '@/lib/query-keys';

interface PrintData {
  id: string;
  name: string;
  description: string | null;
  quiz_questions: Array<{
    question_id: string;
    order_index: number;
    points: number;
    question: {
      id: string;
      content: string;
      type: string;
      question_answers: Array<{
        id: string;
        content: string;
        is_correct: boolean;
      }>;
    } | null;
  }>;
}

export default function PrintQuizClient() {
  const { id } = useParams<{ id: string }>();
  const t = useTranslations('EduQuizPrintPage');
  const { settings, ready, saveFailed, updateSetting, saveSettings } = usePrintSettings(id);

  const {
    data: quiz,
    isLoading,
    isPending,
    isError,
    error,
    refetch,
  } = useApiQuery<PrintData>({
    queryKey: quizKeys.detail(id),
    url: `/api/v1/teacher/quizzes/${id}`,
  });

  // The quiz name is the breadcrumb label; the raw UUID must never render.
  useBreadcrumbLabel(id, quiz?.name);

  const state = detailState(
    { isLoading, isPending, isError, error, hasData: quiz !== undefined },
    [403, 404],
  );

  if (state === 'loading') {
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
      </div>
    );
  }

  if (state === 'error') {
    return <ErrorState onRetry={() => void refetch()} />;
  }

  if (!quiz) {
    const backToQuizzes = { href: '/edu/quizzes', label: t('back_to_quizzes') };
    return (
      <div className="p-6 max-w-4xl mx-auto">
        <EntityNotFound
          titleKey="quiz_not_found"
          descriptionKey="quiz_not_found_desc"
          fallback={backToQuizzes}
        />
      </div>
    );
  }

  const questions = quiz.quiz_questions
    .toSorted((a, b) => a.order_index - b.order_index)
    .flatMap((row) => (row.question ? [{ ...row, question: row.question }] : []));
  const totalPoints = questions.reduce((sum, row) => sum + row.points, 0);

  /** A switch keeps its place but shows no value until the saved settings are read. */
  const switchProps = (key: keyof PrintSettings, switchId: string) => ({
    id: switchId,
    checked: settings[key],
    onCheckedChange: (value: boolean) => updateSetting(key, value),
    disabled: !ready,
    className: ready ? undefined : 'invisible',
  });

  const handlePrint = () => {
    saveSettings();
    window.print();
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6 print:max-w-none print:p-0">
      <div className="no-print space-y-6">
        <BackLink href={`/edu/quizzes/${id}`} label={t('back_to_quiz')} />

        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight">{quiz.name}</h1>
            {quiz.description && (
              <p className="text-sm text-muted-foreground mt-1">{quiz.description}</p>
            )}
          </div>
          <Button onClick={handlePrint} disabled={!ready}>
            <Printer className="w-4 h-4 mr-1.5" /> {t('print_button')}
          </Button>
        </div>

        <Card>
          <CardHeader>
            <h2 className="text-base font-semibold leading-none">{t('settings_title')}</h2>
          </CardHeader>
          {/* New switches after the read: a reused one would animate from the default value. */}
          <CardContent key={ready ? 'ready' : 'pending'} className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="print-student-name">{t('student_name')}</Label>
                <p className="text-xs text-muted-foreground">{t('student_name_desc')}</p>
              </div>
              <Switch {...switchProps('showNameField', 'print-student-name')} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="print-class">{t('class_field')}</Label>
                <p className="text-xs text-muted-foreground">{t('class_field_desc')}</p>
              </div>
              <Switch {...switchProps('showClassField', 'print-class')} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="print-date">{t('date_field')}</Label>
                <p className="text-xs text-muted-foreground">{t('date_field_desc')}</p>
              </div>
              <Switch {...switchProps('showDateField', 'print-date')} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="print-points">{t('points_per_question')}</Label>
                <p className="text-xs text-muted-foreground">{t('points_per_question_desc')}</p>
              </div>
              <Switch {...switchProps('showPoints', 'print-points')} />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="print-answer-key">{t('answer_key')}</Label>
                <p className="text-xs text-muted-foreground">{t('answer_key_desc')}</p>
              </div>
              <Switch {...switchProps('includeAnswerKey', 'print-answer-key')} />
            </div>
          </CardContent>
        </Card>

        {saveFailed && (
          <p role="alert" className="text-sm text-destructive">
            {t('save_failed')}
          </p>
        )}

        <p className="text-sm text-muted-foreground">{t('print_hint')}</p>
      </div>

      {ready && (
        <div className="print-container">
          <style>{`
            @page { margin: 20mm 15mm; }
            .question-block { page-break-inside: avoid; margin-bottom: 2em; }
            .answer-line { border-bottom: 1px solid currentColor; height: 1.5em; margin-top: 0.5em; }
            .answer-bubbles { display: flex; gap: 2em; margin-top: 0.5em; }
            .bubble { display: inline-flex; align-items: center; gap: 0.3em; }
            .bubble-circle { width: 14px; height: 14px; border: 1.5px solid currentColor; border-radius: 50%; display: inline-block; }
            .checkbox-box { width: 14px; height: 14px; border: 1.5px solid currentColor; display: inline-block; }
            .answer-key .correct { color: #070; font-weight: bold; }
            @media print {
              body { font-family: serif; font-size: 12pt; line-height: 1.5; color: #000; }
              .print-container { max-width: 100%; padding: 0; }
              .no-print { display: none !important; }
              .answer-key { break-before: page; page-break-before: always; }
            }
            @media screen {
              .print-container { max-width: 800px; margin: 0 auto; padding: 2em; font-family: serif; font-size: 12pt; line-height: 1.6; }
            }
          `}</style>

          <div className="text-center mb-8">
            <p className="text-xl font-bold">{quiz.name}</p>
            {quiz.description && <p className="text-sm mt-1">{quiz.description}</p>}
            <p className="text-sm mt-4">{t('total', { points: totalPoints })}</p>
          </div>

          <div className="flex gap-8 mb-8">
            {settings.showNameField && (
              <div className="flex min-w-0 flex-1 items-end gap-2">
                <span className="font-medium shrink-0">{t('name')}</span>
                <span className="min-w-0 flex-1 border-b border-current" aria-hidden="true">
                  &nbsp;
                </span>
              </div>
            )}
            {settings.showClassField && (
              <div className="flex min-w-0 flex-1 items-end gap-2">
                <span className="font-medium shrink-0">{t('class')}</span>
                <span className="min-w-0 flex-1 border-b border-current" aria-hidden="true">
                  &nbsp;
                </span>
              </div>
            )}
            {settings.showDateField && (
              <div className="flex min-w-0 flex-1 items-end gap-2">
                <span className="font-medium shrink-0">{t('date')}</span>
                <span className="min-w-0 flex-1 border-b border-current" aria-hidden="true">
                  &nbsp;
                </span>
              </div>
            )}
          </div>

          {questions.map((row, i) => {
            const q = row.question;
            const isMcq = q.type === 'mcq';
            const isTf = q.type === 'true_false';
            const isOpen = q.type === 'open' || q.type === 'spelling';

            return (
              <div key={row.question_id} className="question-block">
                <p className="font-medium mb-2">
                  {i + 1}. {q.content}
                  {settings.showPoints && (
                    <span className="text-xs ml-2 font-normal">
                      {t(row.points !== 1 ? 'pts_plural' : 'pts_single', { count: row.points })}
                    </span>
                  )}
                </p>

                {isMcq && q.question_answers.length > 0 && (
                  <div className="answer-bubbles">
                    {q.question_answers.map((ans) => (
                      <div key={ans.id} className="bubble">
                        <span className="bubble-circle" />
                        <span>{ans.content}</span>
                      </div>
                    ))}
                  </div>
                )}

                {isTf && q.question_answers.length > 0 && (
                  <div className="answer-bubbles">
                    {q.question_answers.map((ans) => (
                      <div key={ans.id} className="bubble">
                        <span className="checkbox-box" />
                        <span>{ans.content}</span>
                      </div>
                    ))}
                  </div>
                )}

                {isOpen && (
                  <div>
                    {Array.from({ length: 3 }).map((_, line) => (
                      <div key={line} className="answer-line" />
                    ))}
                  </div>
                )}
              </div>
            );
          })}

          {settings.includeAnswerKey && (
            <div className="answer-key">
              <h2 className="text-lg font-bold mb-4">{t('answer_key')}</h2>
              {questions.map((row, i) => {
                const q = row.question;
                const correctAnswers = q.question_answers.filter((a) => a.is_correct);
                const isOpen = q.type === 'open' || q.type === 'spelling';

                return (
                  <p key={row.question_id} className="mb-2">
                    {i + 1}.{' '}
                    {correctAnswers.length > 0
                      ? correctAnswers.map((a) => a.content).join(', ')
                      : isOpen
                        ? t('open_question')
                        : t('answer_key_unavailable')}
                  </p>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
