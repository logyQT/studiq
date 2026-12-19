'use client';

import { Button, DialogFooter } from '@studiq/ui';
import { CalendarDays, Lock, Users } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { ContentFormDialogShell } from '@/components/shared/content-form-dialog-shell';
import { CollectionSummaryCard } from '@/components/sharing/collection-summary-card';
import { GroupMonogram } from '@/components/sharing/group-monogram';
import type { ShareKind, ShareVisibility } from '@/components/sharing/share-types';
import type { GroupOption } from '@/hooks/use-group-options';
import { formatDate } from '@/lib/datetime';

export interface CollectionStatsItem {
  id: string;
  name: string;
  count: number;
  visibility?: ShareVisibility;
  groupIds?: string[];
  updatedAt?: string | null;
}

interface CollectionStatsDialogProps {
  kind: ShareKind;
  item: CollectionStatsItem | null;
  open: boolean;
  groups: GroupOption[];
  onOpenChange: (open: boolean) => void;
}

function titleKey(kind: ShareKind) {
  return kind === 'deck' ? 'title_deck' : kind === 'topic' ? 'title_topic' : 'title_bank';
}

function kindKey(kind: ShareKind) {
  return kind === 'deck' ? 'kind_deck' : kind === 'topic' ? 'kind_topic' : 'kind_bank';
}

function captionKey(kind: ShareKind) {
  return kind === 'deck' ? 'caption_deck' : kind === 'topic' ? 'caption_topic' : 'caption_bank';
}

/**
 * The stats surface for a deck, topic or question bank: its resource count,
 * access summary, shared groups and last update, in the same desktop-dialog /
 * mobile-drawer shell as the Share flow.
 */
export function CollectionStatsDialog({
  kind,
  item,
  open,
  groups,
  onOpenChange,
}: CollectionStatsDialogProps) {
  const t = useTranslations('CollectionStats');
  const tCommon = useTranslations('Common');
  const locale = useLocale();
  const groupNameById = useMemo(
    () => new Map(groups.map((group) => [group.id, group.name] as const)),
    [groups],
  );

  if (!item) return null;

  const groupIds = item.groupIds ?? [];
  const sharedGroups = groupIds
    .map((id) => ({ id, name: groupNameById.get(id) }))
    .filter((group): group is { id: string; name: string } => Boolean(group.name));
  const isShared = item.visibility === 'group' || groupIds.length > 0;
  const metricKey = kind === 'bank' ? 'metric_questions' : 'metric_flashcards';
  const glyph = kind === 'bank' ? 'bank' : kind;

  return (
    <ContentFormDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={t(titleKey(kind))}
      description={t('description')}
      contentClassName="sm:max-w-md"
    >
      <div className="space-y-4 py-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:-mx-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:min-h-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:flex-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:overflow-y-auto group-data-[vaul-drawer-direction=bottom]/drawer-content:px-1">
        <CollectionSummaryCard
          iconId={`stats-${item.id}`}
          seed={kind === 'topic' ? item.name : item.id}
          glyph={glyph}
          name={item.name}
          subtitle={t(kindKey(kind))}
        />

        <div className="rounded-xl border bg-primary/5 p-5">
          <p className="text-4xl font-bold tracking-tight text-foreground tabular-nums">
            {item.count}
          </p>
          <p className="mt-1 text-sm font-semibold text-foreground">{t(metricKey)}</p>
          <p className="text-xs text-muted-foreground">{t(captionKey(kind))}</p>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="flex items-start gap-3 rounded-xl border bg-card p-3">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground">
              {isShared ? (
                <Users className="size-4" aria-hidden="true" />
              ) : (
                <Lock className="size-4" aria-hidden="true" />
              )}
            </span>
            <span className="min-w-0">
              <span className="block text-xs font-medium text-muted-foreground">
                {t('access_label')}
              </span>
              <span className="mt-0.5 block text-sm font-semibold text-foreground">
                {isShared ? t('access_groups', { count: groupIds.length }) : t('access_private')}
              </span>
            </span>
          </div>

          {item.updatedAt && (
            <div className="flex items-start gap-3 rounded-xl border bg-card p-3">
              <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/40 text-muted-foreground">
                <CalendarDays className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-xs font-medium text-muted-foreground">
                  {t('updated_label')}
                </span>
                <span className="mt-0.5 block text-sm font-semibold text-foreground">
                  {formatDate(item.updatedAt, locale)}
                </span>
              </span>
            </div>
          )}
        </div>

        {sharedGroups.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-muted-foreground">{t('groups_label')}</p>
            <div className="flex flex-wrap gap-1.5">
              {sharedGroups.map((group) => (
                <span
                  key={group.id}
                  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card py-1 pr-2.5 pl-1 text-xs font-medium text-foreground"
                >
                  <GroupMonogram group={group} className="size-5 text-[10px]" />
                  {group.name}
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <DialogFooter className="shrink-0">
        <Button onClick={() => onOpenChange(false)}>{tCommon('common_close')}</Button>
      </DialogFooter>
    </ContentFormDialogShell>
  );
}
