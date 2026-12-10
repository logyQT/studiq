'use client';

import type { ReviewForecast } from '@studiq/server/models/stats.model';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltipContent,
  Skeleton,
} from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApiQuery } from '@/hooks/use-api';
import { formatDate } from '@/lib/datetime';
import { flashcardKeys } from '@/lib/query-keys';

const RANGES = ['7', '30'] as const;

const dueOn = (day: { due: number; overdue: number }) => day.due + day.overdue;

/** Reviews that come due on each of the next days (#1325). */
export function ReviewForecastCard({ goal }: { goal: number }) {
  const t = useTranslations('ReviewForecast');
  const locale = useLocale();
  const [range, setRange] = useState<(typeof RANGES)[number]>('7');
  // Under `practice`, so a finished session refreshes the bars.
  const { data } = useApiQuery<ReviewForecast>({
    queryKey: [...flashcardKeys.practice.all, 'forecast', range],
    url: `/api/v1/stats/forecast?days=${range}`,
  });
  const { data: settings } = useApiQuery<{ newCardsPerDay: number }>({
    queryKey: [...flashcardKeys.practice.all, 'settings'],
    url: '/api/v1/flashcards/practice/settings',
  });

  // Local midnight: a bare date parses as UTC and shows the day before west of Greenwich.
  const days = (data?.days ?? []).map((day) => ({
    ...day,
    label: formatDate(`${day.date}T00:00:00`, locale),
  }));
  const tomorrow = days[1];

  return (
    <Card data-testid="review-forecast">
      <CardHeader>
        <CardTitle className="text-base">{t('title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2">
          {RANGES.map((r) => (
            <Button
              key={r}
              variant={range === r ? 'default' : 'outline'}
              size="sm"
              onClick={() => setRange(r)}
            >
              {t('range', { days: r })}
            </Button>
          ))}
        </div>

        {!data ? (
          <Skeleton className="h-48 w-full" />
        ) : data.total === 0 ? (
          <p className="py-8 text-center text-muted-foreground">{t('empty')}</p>
        ) : (
          <>
            <p className="text-sm">
              {[
                tomorrow && t('tomorrow', { count: dueOn(tomorrow) }),
                t('next_week', { count: days.slice(0, 7).reduce((sum, d) => sum + dueOn(d), 0) }),
                t('average', { count: data.average }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <ChartContainer
              config={{
                overdue: { label: t('overdue'), color: 'var(--destructive)' },
                due: { label: t('due'), color: 'var(--chart-1)' },
              }}
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={days}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                  <XAxis dataKey="label" fontSize={12} tickLine={false} axisLine={false} />
                  <YAxis fontSize={12} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip content={<ChartTooltipContent />} />
                  <ChartLegend content={<ChartLegendContent />} />
                  {goal > 0 && (
                    <ReferenceLine y={goal} ifOverflow="extendDomain" strokeDasharray="4 4" />
                  )}
                  <Bar
                    dataKey="overdue"
                    stackId="day"
                    fill="var(--color-overdue)"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="due"
                    stackId="day"
                    fill="var(--color-due)"
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </ChartContainer>
            {/* The chart is a picture; this list carries the numbers to screen readers. */}
            <ul className="sr-only">
              {days.map((day) => (
                <li key={day.date} data-date={day.date}>
                  {day.label}: {dueOn(day)}
                </li>
              ))}
            </ul>
          </>
        )}
        {settings && settings.newCardsPerDay > 0 && (
          <p className="text-xs text-muted-foreground">
            {t('new_cards', { count: settings.newCardsPerDay })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
