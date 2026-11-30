'use client';

import { Alert, AlertDescription } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/lib/datetime';

interface ScheduledSeatReduction {
  /** The pool's id: two pools can schedule a reduction on the same day. */
  id: string;
  planLabel: string;
  paid: number;
  target: number;
  at: string;
}

/**
 * One notice per pool with a reduction the provider scheduled for a later
 * date. The plan is named here because the page shows Lite, Pro and Max at
 * once: "the paid count drops to 10" alone cannot say which licence it means.
 *
 * The group is a live region: the schedule appears after a change and a
 * reload, not with the first paint.
 */
export function ScheduledSeatReductions({
  reductions,
}: {
  reductions: readonly ScheduledSeatReduction[];
}) {
  const t = useTranslations('ManageSeatsPage');
  const locale = useLocale();
  if (reductions.length === 0) return null;

  return (
    <output aria-label={t('reductions_scheduled_label')} className="block space-y-4">
      {reductions.map((reduction) => (
        <Alert key={reduction.id}>
          <AlertDescription>
            {t('right_size_pending_decrease', {
              plan: reduction.planLabel,
              paid: reduction.paid,
              target: reduction.target,
              date: formatDate(reduction.at, locale),
            })}
          </AlertDescription>
        </Alert>
      ))}
    </output>
  );
}
