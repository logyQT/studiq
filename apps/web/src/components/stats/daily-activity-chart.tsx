'use client';

import type { DailyActivityItem } from '@studiq/server/models/stats.model';
import {
  Button,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltipContent,
} from '@studiq/ui';
import { useTranslations } from 'next-intl';
import {
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

interface DailyActivityChartProps {
  data: DailyActivityItem[];
  goal: number;
  range: string;
  onRangeChange: (range: string) => void;
}

const RANGES = ['7d', '30d', '1y'] as const;

export function DailyActivityChart({ data, goal, range, onRangeChange }: DailyActivityChartProps) {
  const t = useTranslations('AppStatsPage');

  const chartData = data.map((d) => ({
    date: d.date.slice(5),
    reviews: d.reviews_count,
    correct: d.reviews_correct,
  }));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {RANGES.map((r) => (
          <Button
            key={r}
            variant={range === r ? 'default' : 'outline'}
            size="sm"
            onClick={() => onRangeChange(r)}
          >
            {t(`range_${r}`)}
          </Button>
        ))}
      </div>

      <ChartContainer
        config={{
          reviews: { label: t('reviews'), color: 'var(--chart-1)' },
          correct: { label: t('correct'), color: 'var(--chart-5)' },
          goal: { label: t('daily_goal'), color: 'var(--destructive)' },
        }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
            <XAxis dataKey="date" fontSize={12} tickLine={false} axisLine={false} />
            <YAxis fontSize={12} tickLine={false} axisLine={false} allowDecimals={false} />
            <Tooltip content={<ChartTooltipContent />} />
            <ChartLegend content={<ChartLegendContent />} />
            {goal > 0 && (
              <ReferenceLine
                y={goal}
                ifOverflow="extendDomain"
                stroke="var(--color-goal)"
                strokeDasharray="4 4"
                label={{
                  value: t('daily_goal'),
                  position: 'insideTopRight',
                  fill: 'var(--color-goal)',
                  fontSize: 11,
                }}
              />
            )}
            <Brush dataKey="date" height={30} stroke="var(--chart-1)" fill="var(--muted)" />
            <Bar
              dataKey="reviews"
              fill="var(--color-reviews)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
            <Bar
              dataKey="correct"
              fill="var(--color-correct)"
              radius={[4, 4, 0, 0]}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </ChartContainer>
    </div>
  );
}
