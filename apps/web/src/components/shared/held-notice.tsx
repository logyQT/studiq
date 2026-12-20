'use client';

import { Lock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '@/lib/datetime';

interface HeldNoticeProps {
  /** How many items a published assessment holds right now. */
  heldCount: number;
  /** The latest close among the holding windows; `null` reads "until it is released". */
  heldUntil: string | null;
  /** The short line without a box, for the header of the bank screen (#1189). */
  inline?: boolean;
}

/**
 * The R14 notice: how many items an assessment holds, and until when. The bank payload, a
 * running practice attempt and a completed practice review carry the same fields, so all three
 * screens render this one component. A `null` date always reads "until it is released", because a
 * withheld item outlives its window (R10) and a date that has already passed would be wrong.
 */
export function HeldNotice({ heldCount, heldUntil, inline = false }: HeldNoticeProps) {
  const t = useTranslations('HeldNotice');
  const locale = useLocale();

  if (heldCount <= 0) return null;

  return (
    <p
      role="note"
      data-testid="held-notice"
      className={
        inline
          ? 'flex items-center gap-2'
          : 'flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground'
      }
    >
      <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
      {heldUntil
        ? t(inline ? 'held_line_until' : 'held_notice_until', {
            count: heldCount,
            date: formatDate(heldUntil, locale),
          })
        : t(inline ? 'held_line_released' : 'held_notice_released', { count: heldCount })}
    </p>
  );
}
