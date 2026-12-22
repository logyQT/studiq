'use client';

import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@studiq/ui';
import { Edit, Printer, ScrollText, Send } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ActionMenu, ActionMenuItem } from '@/components/shared/action-menu/action-menu';
import { BackLink } from '@/components/shared/back-link';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';
import { useApiMutation, useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { detailState } from '@/lib/detail-state';
import { quizKeys } from '@/lib/query-keys';

interface QuizDetail {
  id: string;
  name: string;
  description: string | null;
  quiz_questions: {
    question_id: string;
    order_index: number;
    points: number;
    question?: {
      id: string;
      content: string;
      type: string;
    };
  }[];
}

export function QuizDetailClient() {
  const t = useTranslations('EduQuizDetailPage');
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const {
    data: quiz,
    isLoading,
    isPending,
    isError,
    error,
    refetch,
  } = useApiQuery<QuizDetail>({
    queryKey: quizKeys.detail(id),
    url: `/api/v1/teacher/quizzes/${id}`,
  });

  // The quiz name is the breadcrumb leaf; the raw quiz UUID must never render.
  useBreadcrumbLabel(id, quiz?.name);

  // The quiz read stays open (phase 5d); only the writes that would 403 are
  // withheld: unentitled, the edit link and the delete button are replaced by
  // the plan card, so no control on the page can fail with 403. The
  // „create assignment” link stays: it uses the free ad-hoc assignment path.
  const canTemplates = useEntitlement()('quiz.templates');
  const { isPending: entitlementsPending } = useEntitlements();

  const deleteMutation = useApiMutation<void, void>({
    mutationFn: async () => {
      const res = await fetch(`/api/v1/teacher/quizzes/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
    },
    invalidateKeys: [quizKeys.all],
  });

  const handleDelete = async () => {
    if (!confirm(t('delete_confirm'))) return;
    try {
      await deleteMutation.mutateAsync();
      toast.success('Quiz deleted');
      router.push('/edu/quizzes');
    } catch {
      toast.error('Delete failed');
    }
  };

  const state = detailState(
    { isLoading, isPending, isError, error, hasData: quiz !== undefined },
    [403, 404],
  );

  if (state === 'loading' || entitlementsPending) {
    return (
      <div className="p-6 max-w-3xl mx-auto space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-32 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  if (state === 'error') {
    return <ErrorState onRetry={() => void refetch()} />;
  }

  if (!quiz) {
    return (
      <div className="p-6">
        <EntityNotFound
          titleKey="quiz_not_found"
          descriptionKey="quiz_not_found_desc"
          fallback={{ href: '/edu/quizzes', label: t('back_to_quizzes') }}
        />
      </div>
    );
  }

  const questions = quiz.quiz_questions.toSorted((a, b) => a.order_index - b.order_index);
  const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

  return (
    <div className="p-6 max-w-3xl mx-auto space-y-6">
      <BackLink href="/edu/quizzes" label={t('back_to_quizzes')} />

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{quiz.name}</h1>
          {quiz.description && (
            <p className="text-sm text-muted-foreground mt-1">{quiz.description}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-start justify-end gap-2">
          {!canTemplates && (
            <div className="w-72">
              <PlanLockedCard
                title={t('locked_title')}
                description={t('locked_desc')}
                cta={t('locked_cta')}
              />
            </div>
          )}
          <Button variant="outline" size="sm" asChild>
            <Link href={`/edu/assignments/new?quizId=${id}`}>
              <Send className="w-4 h-4 mr-1" /> {t('create_assignment')}
            </Link>
          </Button>
          <ActionMenu
            t={t}
            srLabel={{ k: 'more_actions_for', values: { name: quiz.name } }}
            actions={
              <>
                {canTemplates && (
                  <ActionMenuItem
                    icon={Edit}
                    onSelect={() => {
                      router.push(`/edu/quizzes/${id}/edit`);
                    }}
                  >
                    {t('edit')}
                  </ActionMenuItem>
                )}
                <ActionMenuItem
                  icon={Printer}
                  onSelect={() => {
                    router.push(`/edu/quizzes/${id}/print`);
                  }}
                >
                  {t('print')}
                </ActionMenuItem>
              </>
            }
            deleteAction={
              canTemplates
                ? {
                    label: t('delete'),
                    onSelect: () => {
                      void handleDelete();
                    },
                  }
                : undefined
            }
          />
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {[
          { label: t('questions'), value: questions.length },
          { label: t('total_points'), value: totalPoints },
        ].map((stat) => (
          <Card key={stat.label}>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium text-muted-foreground">
                {stat.label}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-bold">{stat.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {questions.length > 0 ? (
        <div className="space-y-2">
          {questions.map((q, i) => (
            <Card key={q.question_id}>
              <CardContent className="flex items-start gap-3 p-4">
                <span className="text-sm font-medium text-muted-foreground w-6 shrink-0">
                  {i + 1}.
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm">{q.question?.content ?? q.question_id}</p>
                  {q.question && (
                    <Badge variant="outline" className="mt-1 text-xs">
                      {q.question.type.replace('_', ' ')}
                    </Badge>
                  )}
                </div>
                <span className="text-sm text-muted-foreground shrink-0">{q.points} pts</span>
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={ScrollText}
          title={t('no_questions_title')}
          description={t('no_questions_desc')}
          action={
            canTemplates && (
              <Button size="sm" asChild>
                <Link href={`/edu/quizzes/${id}/edit`}>{t('add_questions')}</Link>
              </Button>
            )
          }
        />
      )}
    </div>
  );
}
