'use client';

import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatCard,
} from '@studiq/ui';
import {
  ArrowRight,
  BookOpen,
  Brain,
  FileText,
  Layers,
  Plus,
  RotateCcw,
  Target,
  TrendingUp,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { ContinueCard } from '@/components/app/dashboard/continue-card';
import { DueProgressCard } from '@/components/app/dashboard/due-progress-card';
import { RecentActivityCard } from '@/components/app/dashboard/recent-activity-card';
import { TodayDate } from '@/components/app/dashboard/today-date';
import { UpcomingAssignmentsCard } from '@/components/app/dashboard/upcoming-assignments-card';
import { OnboardingChecklist } from '@/components/app/onboarding-checklist';
import { OverviewSkeleton } from '@/components/shared/overview-skeleton';
import type { StudentOverview } from '@studiq/server/models/student-overview.model';
import { useOrgs } from '@/hooks/use-orgs';
import { useAccountName } from '@/hooks/use-account-name';
import { useApiQuery } from '@/hooks/use-api';
import { useContentGate } from '@/hooks/use-content-gate';
import { greetingName } from '@/lib/greeting-name';
import { STUDENT_OVERVIEW_URL, STUDENT_STATS_URL } from '@/lib/nav-prefetch';
import { studentStatsKeys } from '@/lib/query-keys';
import { formatScorePercent } from '@/lib/stats';

interface StudentStats {
  totalQuizzes: number;
  /** `null` = no attempt had a gradable denominator yet (nothing to score, #619). */
  avgScore: number | null;
  totalQuestionsCreated: number;
  flashcardsPracticed: number;
  flashcardAccuracy: number;
  totalDecks: number;
  totalFlashcards: number;
  dueToday: number;
}

/** next-intl rich-text tag renderer — hoisted so the reference stays stable across renders. */
function renderStrongText(chunks: ReactNode) {
  return <strong>{chunks}</strong>;
}

export default function AppOverviewPage() {
  const { activeOrg } = useOrgs();
  const t = useTranslations('AppOverviewPage');
  const locale = useLocale();
  const router = useRouter();
  const accountName = useAccountName();

  // Stats are derived from decks, cards, reviews and quiz attempts that many
  // screens mutate, so refetch on every dashboard mount instead of serving the
  // cached copy (#347). The checklist reads the same key and options.
  const {
    data: stats,
    isLoading,
    isError: statsError,
    refetch: refetchStats,
  } = useApiQuery<StudentStats>({
    queryKey: studentStatsKeys.all,
    url: STUDENT_STATS_URL,
    staleTime: 0,
  });

  // What to continue, today's progress and the latest activity (#655). Like the stats above it
  // is derived from data many screens change, so it is refetched on every dashboard visit.
  const {
    data: overview,
    isLoading: overviewLoading,
    isError: overviewError,
    refetch: refetchOverview,
  } = useApiQuery<StudentOverview>({
    queryKey: studentStatsKeys.overview,
    url: STUDENT_OVERVIEW_URL,
    staleTime: 0,
  });

  // `profiles.full_name` is the account name; both surfaces (greeting and rosters) read it.
  const userName = greetingName(accountName);

  // One hold for both dashboard reads: the page appears whole once they have
  // settled, and 300 ms later with each card's own placeholder if they have not
  // (see `useContentGate`). The upcoming-assignments read belongs to its card,
  // which keeps its placeholder past the deadline.
  const ready = useContentGate(isLoading || overviewLoading, activeOrg?.id ?? 'personal');

  if (!ready) return <OverviewSkeleton />;

  return (
    <div className="space-y-8" data-slot="app-overview">
      <OnboardingChecklist />

      <div>
        <TodayDate locale={locale} />
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-foreground">
              {t('hello_greeting', { name: userName })}
            </h1>
            {stats && (
              <p className="text-sm text-muted-foreground mt-1">
                {t.rich('due_today', {
                  count: stats.dueToday,
                  strong: renderStrongText,
                })}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="default" size="sm" onClick={() => router.push('/app/study')}>
              <RotateCcw className="w-4 h-4 mr-1.5" />
              {t('continue_reviewing')}
            </Button>
            <Button variant="outline" size="sm" onClick={() => router.push('/app/flashcards')}>
              <Plus className="w-4 h-4 mr-1.5" /> {t('create_deck')}
            </Button>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title={t('flashcards_practiced')}
          value={isLoading ? '...' : (stats?.flashcardsPracticed ?? 0)}
          icon={Brain}
          variant="violet"
        />
        <StatCard
          title={t('avg_score')}
          value={isLoading ? '...' : formatScorePercent(stats?.avgScore)}
          icon={Target}
          variant="emerald"
        />
        <StatCard
          title={t('quizzes_taken')}
          value={isLoading ? '...' : (stats?.totalQuizzes ?? 0)}
          icon={FileText}
          variant="amber"
        />
        <StatCard
          title={t('accuracy')}
          value={isLoading ? '...' : `${stats?.flashcardAccuracy ?? 0}%`}
          icon={TrendingUp}
          variant="rose"
          progress={stats?.flashcardAccuracy}
        />
      </div>

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        <ContinueCard
          quiz={overview?.resume.quiz}
          deck={overview?.resume.deck}
          isLoading={overviewLoading}
          isError={overviewError}
          onRetry={() => refetchOverview()}
        />
        <DueProgressCard
          due={stats?.dueToday}
          reviewed={overview?.reviewedToday}
          isLoading={isLoading || overviewLoading}
          isError={statsError || overviewError}
          onRetry={() => {
            if (statsError) void refetchStats();
            if (overviewError) void refetchOverview();
          }}
        />
        <UpcomingAssignmentsCard />
      </div>

      <RecentActivityCard
        items={overview?.activity}
        isLoading={overviewLoading}
        isError={overviewError}
        onRetry={() => refetchOverview()}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHeader className="pb-4">
            <CardTitle className="flex items-center gap-2 text-base">
              <div className="rounded-lg bg-primary/10 p-1.5">
                <Zap className="h-4 w-4 text-primary" />
              </div>
              {t('quick_actions')}
            </CardTitle>
            <CardDescription>{t('flashcard_actions_desc')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 pb-6">
            <Link href="/app/study" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-violet-500/5 hover:bg-violet-500/10 border border-violet-500/10 hover:border-violet-500/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-violet-500/15 p-3 shrink-0">
                  <RotateCcw className="h-5 w-5 text-violet-600 dark:text-violet-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('continue_reviewing')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t('review_due_desc')}</p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-violet-500 transition-colors shrink-0" />
              </div>
            </Link>

            <Link href="/app/quiz" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-blue-500/5 hover:bg-blue-500/10 border border-blue-500/10 hover:border-blue-500/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-blue-500/15 p-3 shrink-0">
                  <BookOpen className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('take_quiz')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t('take_quiz_desc')}</p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-blue-500 transition-colors shrink-0" />
              </div>
            </Link>

            <Link href="/app/flashcards" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-emerald-500/5 hover:bg-emerald-500/10 border border-emerald-500/10 hover:border-emerald-500/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-emerald-500/15 p-3 shrink-0">
                  <Layers className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('manage_decks')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{t('manage_decks_desc')}</p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-emerald-500 transition-colors shrink-0" />
              </div>
            </Link>

            <Link href="/app/flashcards" className="group block">
              <div className="flex items-center gap-4 p-4 rounded-xl bg-amber-500/5 hover:bg-amber-500/10 border border-amber-500/10 hover:border-amber-500/25 transition-colors cursor-pointer">
                <div className="rounded-xl bg-amber-500/15 p-3 shrink-0">
                  <FileText className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-sm text-foreground">{t('manage_flashcards')}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('manage_flashcards_desc')}
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-amber-500 transition-colors shrink-0" />
              </div>
            </Link>
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <CardHeader className="pb-4">
            <CardTitle className="text-base">{t('content_overview_title')}</CardTitle>
            <CardDescription>{t('content_overview_desc')}</CardDescription>
          </CardHeader>
          <CardContent className="pb-6">
            <div className="space-y-2">
              <div className="flex items-center justify-between p-4 rounded-xl hover:bg-muted/60 border border-transparent hover:border-border/60 transition-all duration-150 group">
                <div className="flex items-center gap-3">
                  <div className="rounded-lg bg-violet-500/10 p-2.5 shrink-0">
                    <Layers className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{t('total_decks')}</p>
                    <p className="text-xs text-muted-foreground">{t('manage_decks_desc')}</p>
                  </div>
                </div>
                {isLoading ? (
                  <div className="h-9 w-12 rounded-lg bg-muted animate-pulse" />
                ) : (
                  <span className="text-3xl font-bold tabular-nums text-foreground">
                    {stats?.totalDecks ?? 0}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl hover:bg-muted/60 border border-transparent hover:border-border/60 transition-all duration-150 group">
                <div className="flex items-center gap-3">
                  <div className="rounded-lg bg-amber-500/10 p-2.5 shrink-0">
                    <Brain className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{t('flashcards')}</p>
                    <p className="text-xs text-muted-foreground">{t('manage_flashcards_desc')}</p>
                  </div>
                </div>
                {isLoading ? (
                  <div className="h-9 w-12 rounded-lg bg-muted animate-pulse" />
                ) : (
                  <span className="text-3xl font-bold tabular-nums text-foreground">
                    {stats?.totalFlashcards ?? 0}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between p-4 rounded-xl hover:bg-muted/60 border border-transparent hover:border-border/60 transition-all duration-150 group">
                <div className="flex items-center gap-3">
                  <div className="rounded-lg bg-emerald-500/10 p-2.5 shrink-0">
                    <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  </div>
                  <div>
                    <p className="font-semibold text-sm">{t('reviews_this_week')}</p>
                    <p className="text-xs text-muted-foreground">{t('continue_reviewing_desc')}</p>
                  </div>
                </div>
                {isLoading ? (
                  <div className="h-9 w-12 rounded-lg bg-muted animate-pulse" />
                ) : (
                  <span className="text-3xl font-bold tabular-nums text-foreground">
                    {stats?.flashcardsPracticed ?? 0}
                  </span>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
