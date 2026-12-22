'use client';

import { Button } from '@studiq/ui';
import { Plus, ScrollText } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { QuizCard, type QuizRow } from '@/components/quizzes/quiz-card';
import { CollectionScreen, useCollectionScreen } from '@/components/shared/collection-screen';
import { CollectionTitleMenu } from '@/components/shared/collection-title-menu';
import { CollectionCardSkeleton, PageGrid } from '@/components/shared/page-grid';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { quizKeys } from '@/lib/query-keys';

/** The row fields the shared collection filters read for a quiz. */
function quizCollectionRow(quiz: QuizRow) {
  return {
    name: quiz.name,
    createdBy: quiz.created_by,
    createdAt: quiz.created_at,
    updatedAt: quiz.updated_at,
  };
}

function QuizzesLibrary({ canTemplates }: { canTemplates: boolean }) {
  const t = useTranslations('EduQuizzesPage');
  const router = useRouter();

  // The list endpoint answers every row and ignores query params, so the shared
  // frame filters and sorts the rows in the browser; the toolbar, cards and
  // action menu are the same ones the deck and bank screens use (#1844).
  const screen = useCollectionScreen<QuizRow>({
    url: '/api/v1/teacher/quizzes',
    persistKey: 'quiz_library_filters',
    queryKey: () => quizKeys.all,
    invalidateKeys: [quizKeys.all],
    clientRows: quizCollectionRow,
    // A quiz is organization-owned and has no class share, so the group
    // dimension has no meaning here and must not render as a dead control.
    groupFilter: false,
  });

  return (
    <CollectionScreen<QuizRow>
      t={t}
      screen={screen}
      title={t('title')}
      titleAction={<CollectionTitleMenu title={t('title')} t={t} />}
      actions={
        <Button asChild>
          <Link href="/edu/quizzes/new">
            <Plus className="h-4 w-4" /> {t('new_quiz')}
          </Link>
        </Button>
      }
      searchPlaceholder={t('search_placeholder')}
      hint={<FirstVisitHint id="quizzes" />}
      skeleton={<CollectionCardSkeleton />}
      skeletonCount={12}
      emptyIcon={<ScrollText className="h-10 w-10 text-muted-foreground" />}
      emptyTitle={t('empty')}
      emptyAction={
        <Button variant="outline" size="sm" onClick={() => router.push('/edu/quizzes/new')}>
          <Plus className="mr-1.5 h-4 w-4" /> {t('new_quiz')}
        </Button>
      }
      noResultsSubject={t('no_results_subject')}
      deleteLabels={{ title: t('delete_title'), description: t('delete_desc') }}
      deletedMessage={t('deleted')}
      createAction={{ label: t('new_quiz'), onClick: () => router.push('/edu/quizzes/new') }}
      renderCard={(quiz) => (
        <QuizCard
          quiz={quiz}
          basePath="/edu/quizzes"
          canManage={canTemplates}
          canDelete={canTemplates}
          t={t}
        />
      )}
    />
  );
}

export function QuizzesClient() {
  const t = useTranslations('EduQuizzesPage');

  // The saved-quiz library is the paid `quiz.templates` surface (phase 5d):
  // unentitled, the list and the "New quiz" button are replaced by the plan
  // card; the reads behind them stay open. While the features query is in
  // flight the check is a provisional `false`, so the pending state shares the
  // loading skeleton and an entitled teacher never flashes the locked card.
  const canTemplates = useEntitlement()('quiz.templates');
  const { isPending: entitlementsPending } = useEntitlements();

  if (entitlementsPending) {
    return <PageGrid cols={4} isLoading skeleton={<CollectionCardSkeleton />} skeletonCount={12} />;
  }

  if (!canTemplates) {
    return (
      <PlanLockedCard
        title={t('locked_title')}
        description={t('locked_desc')}
        cta={t('locked_cta')}
      />
    );
  }

  return <QuizzesLibrary canTemplates={canTemplates} />;
}
