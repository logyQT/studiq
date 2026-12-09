'use client';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ChartContainer,
  ChartTooltipContent,
} from '@studiq/ui';
import { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import {
  Bar,
  BarChart,
  type BarShapeProps,
  CartesianGrid,
  Rectangle,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { InsightsError } from '@/components/stats/insights-error';
import { InsightsGate } from '@/components/stats/insights-gate';
import { type InsightRange, InsightsRange } from '@/components/stats/insights-range';
import { useStudentInsightsGate } from '@/hooks/use-student-insights';
import { MIN_BUCKET_REVIEWS, retentionSample } from '@/lib/study-insights';

/** Smallest bar drawn for a real 0 %, in pixels. */
const MIN_BAR_PX = 4;

/** recharts types bar coordinates as SVG values; they are numbers by the time a shape runs. */
function toPx(value: number | string | undefined): number {
  const parsed = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `BarShapeProps.payload` is the original chart datum, typed loosely by recharts. */
function readReviews(payload: unknown): number | undefined {
  if (!isRecord(payload)) return undefined;
  const reviews = payload.reviews;
  return typeof reviews === 'number' ? reviews : undefined;
}

function RetentionBar(props: BarShapeProps) {
  const reviews = readReviews(props.payload);
  if (!reviews) return null;
  const height = Math.max(toPx(props.height), MIN_BAR_PX);
  return (
    <Rectangle
      fill={props.fill}
      radius={props.radius}
      className={props.className}
      x={toPx(props.x)}
      y={toPx(props.y) - (height - toPx(props.height))}
      width={toPx(props.width)}
      height={height}
    />
  );
}

/**
 * recharts types `shape` as always returning an element, but a bucket without reviews must
 * draw nothing — the component itself returns `null`, so the adapter carries the node type.
 */
function renderRetentionBar(props: BarShapeProps): ReactNode {
  return <RetentionBar {...props} />;
}

/**
 * Retention curve: how often a card is answered correctly as a function of the time since it
 * was last reviewed. A healthy schedule keeps the bars high for longer gaps; a bar that drops
 * early means the intervals are too long for that material.
 */
export function RetentionCurveCard() {
  const t = useTranslations('StudentInsights');
  // The retention curve is a diagnostic read (phase 5d): gated on
  // `stats.insights` by the shared gate hook.
  const [days, setDays] = useState<InsightRange>(30);
  const gate = useStudentInsightsGate(days);
  const { data, isError, refetch } = gate;

  const buckets = data?.retention ?? [];
  const sample = retentionSample(buckets);
  const chart = buckets.map((b) => ({
    label: t(`bucket_${b.bucket}`),
    accuracy: b.accuracy,
    reviews: b.reviews,
    // A bucket with too few reviews is shown but drawn lighter in the tooltip note.
    thin: b.reviews > 0 && b.reviews < MIN_BUCKET_REVIEWS,
  }));

  return (
    <Card>
      <CardHeader className="flex flex-col items-stretch gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-1.5">
          <CardTitle className="text-base">{t('retention_title')}</CardTitle>
          <CardDescription>{t('retention_desc', { days })}</CardDescription>
        </div>
        <InsightsRange days={days} onChange={setDays} label={t('retention_range_label')} />
      </CardHeader>
      <CardContent className="space-y-3">
        <InsightsGate gate={gate} skeleton="h-56 w-full">
          {isError ? (
            <InsightsError onRetry={() => refetch()} />
          ) : sample === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('retention_empty')}</p>
          ) : (
            <>
              <ChartContainer
                config={{ accuracy: { label: t('accuracy'), color: 'var(--chart-5)' } }}
                className="aspect-auto h-[220px] w-full"
              >
                <BarChart data={chart} margin={{ left: 0, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} />
                  <YAxis domain={[0, 100]} tickLine={false} axisLine={false} width={36} unit="%" />
                  <Tooltip
                    content={
                      // The shared tooltip renders no value when it is 0; a real 0 % bucket is
                      // drawn as a 4 px sliver and must still read "0 %".
                      <ChartTooltipContent formatter={(value) => `${String(value)}%`} />
                    }
                  />
                  {/* A bucket without reviews is drawn as no bar at all; a real 0 % keeps a sliver. */}
                  <Bar
                    dataKey="accuracy"
                    fill="var(--color-accuracy)"
                    radius={[6, 6, 0, 0]}
                    shape={renderRetentionBar}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ChartContainer>
              <p className="text-xs text-muted-foreground">
                {t('retention_axis')} {t('retention_sample', { count: sample })}
              </p>
              {chart.some((b) => b.thin) && (
                <p className="text-xs text-muted-foreground">
                  {t('retention_thin', { min: MIN_BUCKET_REVIEWS })}
                </p>
              )}
            </>
          )}
        </InsightsGate>
      </CardContent>
    </Card>
  );
}
