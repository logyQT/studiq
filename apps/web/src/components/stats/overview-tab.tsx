'use client';

import type { StateBreakdown } from '@studiq/server/models/flashcard-practice.model';
import type {
  ActivityResponse,
  WeakDeckItem,
  WeakPointsResponse,
  WeakTopicItem,
} from '@studiq/server/models/stats.model';
import { Card, CardContent, CardHeader, CardTitle, Skeleton, StatCard } from '@studiq/ui';
import { AlertTriangle, Brain, CalendarDays, CheckCircle2, Target, TrendingUp } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { DailyActivityChart } from '@/components/stats/daily-activity-chart';
import { ReviewForecastCard } from '@/components/stats/review-forecast-card';
import { StateBreakdownChart } from '@/components/stats/state-breakdown-chart';
import { WeakPointsList } from '@/components/stats/weak-points-list';
import { PlanLockedCard } from '@/components/shared/plan-locked-card';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { flashcardKeys } from '@/lib/query-keys';
import { summarizeWeeklyActivity, todayReviewCount } from '@/lib/stats';
import type { DueBreakdown, DueByScope, WeakPointScope } from '@/lib/weak-points';

/**
 * One weak-points card. The read is a diagnostic (phase 5d): gated on
 * `stats.insights` and disabled for a free student so no 403 fires on every
 * visit; the descriptive cards above stay open.
 */
function WeakPointsCard({
  title,
  items,
  type,
  due,
  canInsights,
  entitlementsPending,
  weakLoading,
}: {
  title: string;
  items: WeakDeckItem[] | WeakTopicItem[];
  type: WeakPointScope;
  /** Counts for this card's scope; `undefined` while the read is pending or has failed. */
  due?: DueByScope;
  canInsights: boolean;
  entitlementsPending: boolean;
  weakLoading: boolean;
}) {
  const t = useTranslations('AppStatsPage');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {weakLoading || entitlementsPending ? (
          <Skeleton className="h-32 w-full" />
        ) : !canInsights ? (
          <PlanLockedCard
            title={t('locked_title')}
            description={t('locked_desc')}
            cta={t('locked_cta')}
          />
        ) : (
          <WeakPointsList items={items} type={type} due={due} />
        )}
      </CardContent>
    </Card>
  );
}

export function OverviewTab() {
  const t = useTranslations('AppStatsPage');
  const [range, setRange] = useState('7d');

  const { data: activity, isLoading: activityLoading } = useApiQuery<ActivityResponse>({
    queryKey: [...flashcardKeys.all, 'stats', 'activity', range],
    url: `/api/v1/stats/activity?range=${range}`,
  });

  const { data: states } = useApiQuery<StateBreakdown>({
    queryKey: flashcardKeys.practice.states,
    url: '/api/v1/flashcards/practice/states',
  });

  // The weak-points read is a diagnostic (phase 5d): gated on `stats.insights`
  // and disabled for a free student so no 403 fires on every visit; the
  // descriptive cards above stay open.
  const canInsights = useEntitlement()('stats.insights');
  const { isPending: entitlementsPending } = useEntitlements();

  const { data: weakPoints, isLoading: weakLoading } = useApiQuery<WeakPointsResponse>({
    queryKey: [...flashcardKeys.all, 'stats', 'weak-points'],
    url: '/api/v1/stats/weak-points',
    enabled: canInsights,
  });

  // The rows' Review action needs the due count of each deck and topic. Same
  // gate as the lists above, so a free student never fires the read (#1341).
  const { data: dueBreakdown } = useApiQuery<DueBreakdown>({
    queryKey: flashcardKeys.practice.dueBreakdown,
    url: '/api/v1/flashcards/practice/due/breakdown',
    enabled: canInsights,
  });

  // „Powtórki w tym tygodniu” and „Poprawne” are a fixed last-7-days metric; the range
  // selector only recalcs the chart, so both cards read the same weekly window (#383).
  const weekly = summarizeWeeklyActivity(activity?.items);
  const todayReviews = todayReviewCount(activity?.items);
  const dailyGoal = activity?.dailyReviewGoal ?? 0;

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          title={t('reviews_this_week')}
          value={activityLoading ? '...' : weekly.reviews}
          icon={CalendarDays}
          variant="blue"
        />
        <StatCard
          title={t('correct')}
          value={activityLoading ? '...' : weekly.correct}
          icon={CheckCircle2}
          variant="emerald"
        />
        <StatCard
          title={t('due_today')}
          value={states?.learning ?? '...'}
          icon={Brain}
          variant="amber"
        />
        <StatCard
          title={t('daily_goal')}
          value={
            activityLoading
              ? '...'
              : dailyGoal > 0
                ? `${todayReviews} / ${dailyGoal}`
                : todayReviews
          }
          icon={Target}
          variant="violet"
        />
        <StatCard
          title={t('state_review')}
          value={states?.review ?? '...'}
          icon={TrendingUp}
          variant="emerald"
        />
        <StatCard
          title={t('state_leech')}
          value={states?.leeched ?? '...'}
          icon={AlertTriangle}
          variant="rose"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('daily_activity')}</CardTitle>
          </CardHeader>
          <CardContent>
            {activityLoading ? (
              <Skeleton className="h-48 w-full" />
            ) : (
              <div className="min-h-[260px]">
                <DailyActivityChart
                  data={activity?.items ?? []}
                  goal={activity?.dailyReviewGoal ?? 0}
                  range={range}
                  onRangeChange={setRange}
                />
              </div>
            )}
          </CardContent>
        </Card>

        <ReviewForecastCard goal={dailyGoal} />

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t('state_breakdown')}</CardTitle>
          </CardHeader>
          <CardContent>
            {!states ? (
              <Skeleton className="h-48 w-full" />
            ) : (
              <div className="min-h-[260px]">
                <StateBreakdownChart states={states} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <WeakPointsCard
          title={t('weak_decks')}
          items={weakPoints?.weakDecks ?? []}
          type="deck"
          due={dueBreakdown?.byDeck}
          canInsights={canInsights}
          entitlementsPending={entitlementsPending}
          weakLoading={weakLoading}
        />
        <WeakPointsCard
          title={t('weak_topics')}
          items={weakPoints?.weakTopics ?? []}
          type="topic"
          due={dueBreakdown?.byTopic}
          canInsights={canInsights}
          entitlementsPending={entitlementsPending}
          weakLoading={weakLoading}
        />
      </div>
    </div>
  );
}
