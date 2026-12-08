'use client';

import { Button, Card, CardContent, CardHeader, CardTitle } from '@studiq/ui';
import { Plus, ScrollText } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { QuizActionMenu } from '@/components/quizzes/quiz-action-menu';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';
import { ListPageHeader } from '@/components/edu/list-page-header';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { formatDateTime } from '@/lib/datetime';
import { quizKeys } from '@/lib/query-keys';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';

interface Quiz {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  quiz_questions: { count: number }[];
}

export function QuizzesClient() {
  const t = useTranslations('EduQuizzesPage');
  const locale = useLocale();

  // The saved-quiz library is the paid `quiz.templates` surface (phase 5d):
  // unentitled, the list and the "New quiz" button are replaced by the plan
  // card; the reads behind them stay open. While the features query is in
  // flight the check is a provisional `false`, so the pending state shares the
  // loading skeleton and an entitled teacher never flashes the locked card.
  const canTemplates = useEntitlement()('quiz.templates');
  const { isPending: entitlementsPending } = useEntitlements();

  const {
    data: quizzes,
    isLoading,
    isError,
    refetch,
  } = useApiQuery<Quiz[]>({
    queryKey: quizKeys.all,
    url: '/api/v1/teacher/quizzes',
    enabled: canTemplates,
  });

  if (isLoading || entitlementsPending) {
    return (
      <div className="p-6 space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-32 bg-muted animate-pulse rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6">
      <ListPageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canTemplates && (
            <Button asChild>
              <Link href="/edu/quizzes/new">
                <Plus className="w-4 h-4 mr-1" /> {t('new_quiz')}
              </Link>
            </Button>
          )
        }
      />

      {!canTemplates ? (
        <PlanLockedCard
          title={t('locked_title')}
          description={t('locked_desc')}
          cta={t('locked_cta')}
        />
      ) : isError ? (
        <ErrorState onRetry={() => refetch()} />
      ) : !quizzes || quizzes.length === 0 ? (
        <EmptyState icon={ScrollText} title={t('empty')} description={t('empty_desc')} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {/* The link carries the card's vertical padding, so the anchor covers
              the whole padding box: padding on the card itself sat outside the
              anchor and left a dead strip at the bottom (#1843 QA). */}
          {quizzes.map((quiz) => (
            <Card
              key={quiz.id}
              className="relative flex-1 hover:bg-accent/50 transition-colors cursor-pointer py-0"
            >
              <Link href={`/edu/quizzes/${quiz.id}`} className="flex flex-1 flex-col py-6">
                <CardHeader>
                  {/* The trigger takes the card's top-right corner, so the title
                      keeps that corner clear at every width. */}
                  <CardTitle className="text-base pr-10">{quiz.name}</CardTitle>
                </CardHeader>
                <CardContent>
                  {quiz.description && (
                    <p className="text-sm text-muted-foreground line-clamp-2 mb-2">
                      {quiz.description}
                    </p>
                  )}
                  <div className="flex items-center gap-4 text-xs text-muted-foreground">
                    <span>{t('questions', { count: quiz.quiz_questions[0]?.count ?? 0 })}</span>
                    <span>
                      {t('last_updated', { date: formatDateTime(quiz.created_at, locale) })}
                    </span>
                  </div>
                </CardContent>
              </Link>
              {/* Outside the anchor on purpose: a button inside a link is not
                  conforming HTML, and the anchor's default action would take the
                  click (#1690). `top-4` centres the 32px trigger on the title
                  line, which starts at the link's `py-6`, and `right-3` matches
                  the deck, topic and bank card triggers: their `p-5` panel with
                  the hover wrapper's `-mr-2` puts the trigger 12px from the
                  card's right edge. */}
              <div className="absolute right-3 top-4 z-10">
                <QuizActionMenu quiz={quiz} canDelete={canTemplates} />
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
