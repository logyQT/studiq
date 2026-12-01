'use client';

import type { WeakDeckItem, WeakTopicItem } from '@studiq/server/models/stats.model';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  cramHref,
  type DueByScope,
  reviewAvailability,
  reviewHref,
  type WeakPointScope,
  weakPointId,
} from '@/lib/weak-points';
import { cn } from '@/lib/utils';

interface WeakPointsListProps {
  items: WeakDeckItem[] | WeakTopicItem[];
  type: WeakPointScope;
  /** Due cards for this card's scope (`byDeck` or `byTopic`); `undefined` when unknown. */
  due?: DueByScope;
}

export function WeakPointsList({ items, type, due }: WeakPointsListProps) {
  const t = useTranslations('AppStatsPage');
  const router = useRouter();

  if (items.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-8">
        {type === 'deck' ? t('no_weak_decks') : t('no_weak_topics')}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const id = weakPointId(item);
        const nothingDue = reviewAvailability(due, id) === 'disabled';
        const review = (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-disabled={nothingDue || undefined}
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={() => {
              if (nothingDue) return;
              router.push(reviewHref(type, id));
            }}
          >
            {t('action_review')}
          </Button>
        );

        return (
          <div key={id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{item.name}</p>
              <p className="text-xs text-muted-foreground">
                {t('attempts_count', { count: item.totalAttempts })}
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <div className="h-2 w-24 rounded-full bg-muted overflow-hidden">
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    item.accuracy >= 80
                      ? 'bg-emerald-500'
                      : item.accuracy >= 50
                        ? 'bg-amber-500'
                        : 'bg-rose-500',
                  )}
                  style={{ width: `${item.accuracy}%` }}
                />
              </div>
              <span
                className={cn(
                  'text-sm font-medium tabular-nums w-10 text-right',
                  item.accuracy >= 80
                    ? 'text-emerald-600'
                    : item.accuracy >= 50
                      ? 'text-amber-600'
                      : 'text-rose-600',
                )}
              >
                {item.accuracy}%
              </span>
              {nothingDue ? (
                <Tooltip>
                  <TooltipTrigger asChild>{review}</TooltipTrigger>
                  <TooltipContent className="max-w-60">{t('review_nothing_due')}</TooltipContent>
                </Tooltip>
              ) : (
                review
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => router.push(cramHref(type, id))}
              >
                {t('action_cram')}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
