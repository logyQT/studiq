'use client';

import type {
  ProblematicQuestionStats,
  TeacherFeedItem,
  TeacherGroupPerformance,
} from '@studiq/server/models/stats.model';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, StatCard } from '@studiq/ui';
import { ArrowRight, ClipboardCheck, FileText, Layers, Plus, Users, Zap } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ActivityFeedCard } from '@/components/edu/dashboard/activity-feed-card';
import { GroupPerformanceCard } from '@/components/edu/dashboard/group-performance-card';
import { ProblemQuestionsCard } from '@/components/edu/dashboard/problem-questions-card';
import { AccountType } from '@studiq/authz';
import { NextStepsChecklist } from '@/components/shared/next-steps-checklist';
import { OverviewSkeleton } from '@/components/shared/overview-skeleton';
import { useApiQuery } from '@/hooks/use-api';
import { useContentGate } from '@/hooks/use-content-gate';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useOrgs } from '@/hooks/use-orgs';
import { teacherStatsKeys } from '@/lib/query-keys';
import { TEACHER_FEED_LIMIT, TEACHER_RESULT_DAYS } from '@/lib/stats';

interface TeacherStats {
  totalQuestions: number;
  totalFlashcards: number;
  subject?: { problematicQuestions?: ProblematicQuestionStats[] };
}

/** A dashboard is looked at again and again: refetch after a minute, not never. */
const STALE_MS = 60_000;

export default function EduOverviewPage() {
  const t = useTranslations('EduOverviewPage');
  const { activeOrg, isPending: orgsPending } = useOrgs();

  // Group results and the activity feed are diagnostic reads (phase 5d): gated on
  // `stats.insights`. While unentitled the two queries stay disabled — a free teacher
  // never fires a 403 on every dashboard load — and the cards show the plan card
  // instead of their body.
  const canInsights = useEntitlement()('stats.insights');
  const { isPending: entitlementsPending } = useEntitlements();

  // The active organization is part of every key: switching it must not show the other
  // organization's numbers while the new ones load.
  const orgId = activeOrg?.id ?? null;

  const {
    data: stats,
    isLoading: statsLoading,
    isError: statsError,
    refetch: refetchStats,
  } = useApiQuery<TeacherStats>({
    queryKey: teacherStatsKeys.overview(orgId),
    url: '/api/v1/stats/teacher',
    staleTime: STALE_MS,
    enabled: !orgsPending,
  });
  const {
    data: groups,
    isLoading: groupsLoading,
    isError: groupsError,
    refetch: refetchGroups,
  } = useApiQuery<TeacherGroupPerformance>({
    queryKey: teacherStatsKeys.groups(orgId, TEACHER_RESULT_DAYS),
    url: `/api/v1/stats/teacher/groups?days=${TEACHER_RESULT_DAYS}`,
    staleTime: STALE_MS,
    enabled: !orgsPending && canInsights,
  });
  const {
    data: feed,
    isLoading: feedLoading,
    isError: feedError,
    refetch: refetchFeed,
  } = useApiQuery<TeacherFeedItem[]>({
    queryKey: teacherStatsKeys.feed(orgId),
    url: `/api/v1/stats/teacher/feed?limit=${TEACHER_FEED_LIMIT}`,
    staleTime: STALE_MS,
    enabled: !orgsPending && canInsights,
  });

  // While the organizations or the features are pending the gated queries are disabled, so
  // TanStack's `isLoading` is false even though there is nothing to show yet: treat "waiting
  // for the org/entitlements" as pending too, so an entitled teacher never flashes the plan card.
  const statsPending = statsLoading || orgsPending;
  const groupsPending = groupsLoading || orgsPending || entitlementsPending;
  const feedPending = feedLoading || orgsPending || entitlementsPending;

  // Distinct learners and attempts from the aggregate itself: a learner in two groups is one
  // learner, so the totals are never the sum of the group rows. A failed read shows a dash.
  const students = groups?.totals.students;
  const completed = groups?.totals.completedAttempts;

  // The three reads above are this page's whole content, and the insights feed is the slowest
  // of them. The page appears whole once all three settle, and 300 ms later with each card's
  // own placeholder if they have not (see `useContentGate`).
  const ready = useContentGate(statsPending || groupsPending || feedPending, orgId ?? 'personal');

  if (!ready) return <OverviewSkeleton />;

  return (
    <div className="space-y-8" data-slot="edu-overview">
      <NextStepsChecklist persona={AccountType.EDUCATOR} />

      {/* Stat Cards */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title={t('total_questions')}
          value={statsPending ? '...' : statsError ? '—' : (stats?.totalQuestions ?? 0)}
          icon={FileText}
          variant="blue"
        />
        <StatCard
          title={t('flashcards')}
          value={statsPending ? '...' : statsError ? '—' : (stats?.totalFlashcards ?? 0)}
          icon={Layers}
          variant="violet"
        />
        <StatCard
          title={t('students_stat')}
          value={groupsPending ? '...' : groupsError || !canInsights ? '—' : (students ?? 0)}
          icon={Users}
          variant="emerald"
        />
        <StatCard
          title={t('completed_stat', { days: TEACHER_RESULT_DAYS })}
          value={groupsPending ? '...' : groupsError || !canInsights ? '—' : (completed ?? 0)}
          icon={ClipboardCheck}
          variant="amber"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <GroupPerformanceCard
            data={groups}
            isLoading={groupsPending}
            isError={groupsError}
            onRetry={() => refetchGroups()}
            days={TEACHER_RESULT_DAYS}
            locked={!canInsights}
          />
        </div>
        <ActivityFeedCard
          items={feed}
          isLoading={feedPending}
          isError={feedError}
          onRetry={() => refetchFeed()}
          locked={!canInsights}
        />
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <ProblemQuestionsCard
          questions={stats?.subject?.problematicQuestions}
          isLoading={statsPending}
          isError={statsError}
          onRetry={() => refetchStats()}
        />

        {/* Quick Actions */}
        <Card className="overflow-hidden">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <div className="rounded-lg bg-primary/10 p-1.5">
                <Zap className="h-4 w-4 text-primary" />
              </div>
              {t('quick_actions')}
            </CardTitle>
            <CardDescription>{t('quick_actions_desc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 pb-6">
            <Link href="/edu/questions" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-primary/5 hover:bg-primary/10 border border-primary/10 hover:border-primary/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-primary/15 p-3 shrink-0">
                  <FileText className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('create_question')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('create_question_desc')}
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-primary transition-colors shrink-0" />
              </div>
            </Link>

            <Link href="/edu/flashcards" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-chart-4/5 hover:bg-chart-4/10 border border-chart-4/10 hover:border-chart-4/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-chart-4/15 p-3 shrink-0">
                  <Plus className="h-5 w-5 text-chart-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('create_flashcard')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('create_flashcard_desc')}
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-chart-4 transition-colors shrink-0" />
              </div>
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
