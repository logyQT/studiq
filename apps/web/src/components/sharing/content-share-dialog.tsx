'use client';

import { Button, DialogFooter, Input, Label } from '@studiq/ui';
import { Check, Clock3, Globe2, Loader2, Lock, Search, Share2, Users, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useMemo, useState } from 'react';
import type { GroupOption } from '@/hooks/use-group-options';
import { ContentFormDialogShell } from '@/components/shared/content-form-dialog-shell';
import { ContentFormError } from '@/components/shared/content-form-error';
import { CollectionSummaryCard } from '@/components/sharing/collection-summary-card';
import { GroupMonogram } from '@/components/sharing/group-monogram';
import type {
  ShareKind,
  ShareVisibility,
  ShareableContent,
} from '@/components/sharing/share-types';
import { cn } from '@/lib/utils';

interface ContentShareDialogProps<T extends ShareableContent> {
  kind: ShareKind;
  item: T;
  countLabel: string;
  open: boolean;
  bodyKey: number;
  groups: GroupOption[];
  recentGroups: GroupOption[];
  pending?: boolean;
  error?: string | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (share: { visibility: ShareVisibility; groupIds: string[] }) => Promise<boolean>;
}

function initialVisibility(item: ShareableContent): ShareVisibility {
  return item.visibility === 'group' || (item.groupIds?.length ?? 0) > 0 ? 'group' : 'personal';
}

function GroupToggleButton({
  group,
  selected,
  variant,
  onToggle,
}: {
  group: GroupOption;
  selected: boolean;
  variant: 'chip' | 'row';
  onToggle: (groupId: string) => void;
}) {
  const isChip = variant === 'chip';
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onToggle(group.id)}
      className={cn(
        'transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        isChip
          ? cn(
              'inline-flex items-center gap-1.5 rounded-full border py-1 pr-2.5 pl-1 text-xs font-medium',
              selected
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-border bg-card text-foreground hover:border-primary/30 hover:bg-muted/40',
            )
          : cn(
              'flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left',
              selected ? 'bg-primary/5' : 'hover:bg-muted/50',
            ),
      )}
    >
      <GroupMonogram
        group={group}
        className={isChip ? 'size-5 text-[10px]' : 'size-7 text-[11px]'}
      />
      {isChip ? (
        <>
          {group.name}
          {selected && <Check className="size-3" aria-hidden="true" />}
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {group.name}
          </span>
          <span
            className={cn(
              'flex size-4 shrink-0 items-center justify-center rounded-sm border',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/40 bg-background',
            )}
            aria-hidden="true"
          >
            {selected && <Check className="size-3" />}
          </span>
        </>
      )}
    </button>
  );
}

interface ShareBodyProps<T extends ShareableContent> extends Omit<
  ContentShareDialogProps<T>,
  'bodyKey'
> {
  onCancel: () => void;
}

function ShareBody<T extends ShareableContent>({
  kind,
  item,
  countLabel,
  open,
  groups,
  recentGroups,
  pending = false,
  error,
  onOpenChange,
  onSubmit,
  onCancel,
}: ShareBodyProps<T>) {
  const t = useTranslations('ContentShare');
  const tCommon = useTranslations('Common');
  const accessLabelId = useId();
  const [visibility, setVisibility] = useState<ShareVisibility>(() => initialVisibility(item));
  const [groupIds, setGroupIds] = useState<string[]>(() =>
    initialVisibility(item) === 'group' ? [...new Set(item.groupIds ?? [])].toSorted() : [],
  );
  const [search, setSearch] = useState('');

  const selected = new Set(groupIds);
  const offeredIds = new Set(groups.map((group) => group.id));
  const selectedOfferedCount = groupIds.filter((id) => offeredIds.has(id)).length;
  const savedVisibility = initialVisibility(item);
  const savedGroupCount =
    savedVisibility === 'group'
      ? (item.groupIds ?? []).filter((id) => offeredIds.has(id)).length
      : 0;
  const groupsMissing = visibility === 'group' && selectedOfferedCount === 0;
  const subtitle =
    savedVisibility === 'group'
      ? t('current_groups', { count: savedGroupCount })
      : t('current_private');

  const sortedGroups = useMemo(
    () => [...groups].toSorted((a, b) => a.name.localeCompare(b.name)),
    [groups],
  );
  const filteredGroups = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    if (!needle) return sortedGroups;
    return sortedGroups.filter((group) => group.name.toLocaleLowerCase().includes(needle));
  }, [search, sortedGroups]);

  const toggleGroup = (groupId: string) => {
    setGroupIds((previous) =>
      previous.includes(groupId) ? previous.filter((id) => id !== groupId) : [...previous, groupId],
    );
  };

  async function handleSubmit() {
    if (groupsMissing || pending) return;
    const saved = await onSubmit({
      visibility,
      groupIds: visibility === 'group' ? groupIds : [],
    });
    if (saved) onOpenChange(false);
  }

  const titleKey = kind === 'deck' ? 'title_deck' : kind === 'topic' ? 'title_topic' : 'title_bank';
  const glyph = kind === 'bank' ? 'bank' : kind;

  return (
    <ContentFormDialogShell
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
      title={t(titleKey)}
      description={t('dialog_description')}
      contentClassName="sm:max-w-xl"
    >
      <div className="space-y-5 py-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:-mx-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:min-h-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:flex-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:overflow-y-auto group-data-[vaul-drawer-direction=bottom]/drawer-content:px-1">
        <CollectionSummaryCard
          iconId={`share-${item.id}`}
          seed={kind === 'topic' ? item.name : item.id}
          glyph={glyph}
          name={item.name}
          subtitle={`${countLabel} · ${subtitle}`}
          trailing={
            <span className="flex shrink-0 items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {savedVisibility === 'group' ? (
                <Globe2 className="size-3" aria-hidden="true" />
              ) : (
                <Lock className="size-3" aria-hidden="true" />
              )}
              {savedVisibility === 'group' ? t('kind_group_badge') : t('kind_private_badge')}
            </span>
          }
        />

        <div className="space-y-2">
          <Label id={accessLabelId} className="text-sm font-medium">
            {t('access_label')}
          </Label>
          {/* The full access card is the radio target and carries its own description; a
              native radio input cannot hold that content, so the card takes the radio role. */}
          {/* eslint-disable jsx-a11y/prefer-tag-over-role -- see above. */}
          <div
            role="radiogroup"
            aria-labelledby={accessLabelId}
            className="grid gap-2 sm:grid-cols-2"
          >
            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'personal'}
              onClick={() => setVisibility('personal')}
              className={cn(
                'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                visibility === 'personal'
                  ? 'border-primary/50 bg-primary/5 shadow-sm'
                  : 'border-border bg-card hover:border-primary/30 hover:bg-muted/30',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border',
                  visibility === 'personal'
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-muted/40 text-muted-foreground',
                )}
              >
                <Lock className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-semibold text-foreground">
                  {t('access_private_title')}
                </span>
                <span className="block text-xs leading-snug text-muted-foreground">
                  {t('access_private_desc')}
                </span>
              </span>
              <span
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                  visibility === 'personal'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border',
                )}
              >
                {visibility === 'personal' && <Check className="size-3" aria-hidden="true" />}
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'group'}
              onClick={() => setVisibility('group')}
              className={cn(
                'flex items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                visibility === 'group'
                  ? 'border-primary/50 bg-primary/5 shadow-sm'
                  : 'border-border bg-card hover:border-primary/30 hover:bg-muted/30',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border',
                  visibility === 'group'
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-muted/40 text-muted-foreground',
                )}
              >
                <Users className="size-4" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="block text-sm font-semibold text-foreground">
                  {t('access_groups_title')}
                </span>
                <span className="block text-xs leading-snug text-muted-foreground">
                  {t('access_groups_desc')}
                </span>
              </span>
              <span
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                  visibility === 'group'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border',
                )}
              >
                {visibility === 'group' && <Check className="size-3" aria-hidden="true" />}
              </span>
            </button>
          </div>
          {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
        </div>

        {visibility === 'group' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <Label className="text-sm font-medium">{t('groups_label')}</Label>
              <span className="text-xs text-muted-foreground">
                {t('groups_selected_count', { count: selectedOfferedCount })}
              </span>
            </div>

            {recentGroups.length > 0 && (
              <div className="space-y-1.5">
                <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <Clock3 className="size-3.5" aria-hidden="true" />
                  {t('recent_groups')}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {recentGroups.map((group) => (
                    <GroupToggleButton
                      key={group.id}
                      group={group}
                      selected={selected.has(group.id)}
                      variant="chip"
                      onToggle={toggleGroup}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t('groups_search_placeholder')}
                aria-label={t('groups_search_placeholder')}
                className="pl-9"
              />
              {search && (
                <button
                  type="button"
                  aria-label={t('groups_search_clear')}
                  onClick={() => setSearch('')}
                  className="absolute top-1/2 right-2.5 flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {groups.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed bg-muted/20 px-4 py-6 text-center">
                <Users className="size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium text-foreground">{t('groups_empty_title')}</p>
                <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                  {t('groups_empty_desc')}
                </p>
              </div>
            ) : filteredGroups.length === 0 ? (
              <div className="rounded-xl border border-dashed bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
                {t('groups_no_matches')}
              </div>
            ) : (
              <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border bg-card p-1.5">
                {filteredGroups.map((group) => (
                  <GroupToggleButton
                    key={group.id}
                    group={group}
                    selected={selected.has(group.id)}
                    variant="row"
                    onToggle={toggleGroup}
                  />
                ))}
              </div>
            )}

            {groupsMissing && <p className="text-xs text-destructive">{t('groups_required')}</p>}
          </div>
        )}

        <ContentFormError message={error ?? undefined} />
      </div>

      <DialogFooter className="shrink-0">
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          {tCommon('common_cancel')}
        </Button>
        <Button onClick={() => void handleSubmit()} disabled={pending || groupsMissing}>
          {pending ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <Share2 className="size-4" aria-hidden="true" />
          )}
          {pending ? t('saving') : t('save_share')}
        </Button>
      </DialogFooter>
    </ContentFormDialogShell>
  );
}

/**
 * The dedicated sharing surface for a deck, topic or question bank: a centered
 * dialog on desktop and a bottom drawer below `lg`. The body remounts per open
 * (`bodyKey`), so every opening starts from the item's saved share state.
 */
export function ContentShareDialog<T extends ShareableContent>({
  open,
  bodyKey,
  onOpenChange,
  ...props
}: ContentShareDialogProps<T>) {
  return (
    <ShareBody
      key={bodyKey}
      open={open}
      {...props}
      onOpenChange={onOpenChange}
      onCancel={() => onOpenChange(false)}
    />
  );
}
