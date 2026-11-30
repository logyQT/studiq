'use client';

import { Button } from '@studiq/ui';
import { useTranslations } from 'next-intl';

/** The periods the student insight cards offer. The API serves any `days` from 1 to 365. */
export const INSIGHT_RANGES = [7, 30, 90] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];

interface InsightsRangeProps {
  days: InsightRange;
  onChange: (days: InsightRange) => void;
  /** What the group is called to a screen reader, e.g. "Study time range". */
  label: string;
}

/**
 * The period selector of a student insight card (#657): each card keeps its own, so changing one
 * does not refetch the others. It sits outside the entitlement gate, like the card title, so it
 * is there whether or not the data is.
 */
export function InsightsRange({ days, onChange, label }: InsightsRangeProps) {
  const t = useTranslations('StudentInsights');

  return (
    <fieldset className="flex max-w-full shrink-0 flex-wrap items-center gap-2" aria-label={label}>
      {INSIGHT_RANGES.map((range) => (
        <Button
          key={range}
          size="sm"
          variant={days === range ? 'default' : 'outline'}
          aria-pressed={days === range}
          onClick={() => onChange(range)}
        >
          {/* Not the plain "7 days" of the activity chart on the same page: a different selector. */}
          {t('study_range_days', { days: range })}
        </Button>
      ))}
    </fieldset>
  );
}
