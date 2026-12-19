'use client';

import { Loader2, Settings2, Share2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { DropdownMenuSeparator, Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';
import { ActionMenuItem, ActionMenuSub } from '@/components/shared/action-menu/action-menu';
import { groupInitials } from '@/components/sharing/group-initials';
import { GroupMonogram } from '@/components/sharing/group-monogram';
import type { GroupOption } from '@/hooks/use-group-options';
import { getAvatarColors } from '@/lib/color-utils';
import { cn } from '@/lib/utils';

const MAX_SHARED_GROUP_AVATARS = 5;
const AVATAR_SIZE_PX = 24;
const AVATAR_GAP_PX = 4;

/** Everything a collection card needs from the collection's share state. */
export interface ShareCardControls {
  /** Groups this item is currently shared with, in display order. */
  sharedGroups: GroupOption[];
  /** Resolved shared groups the caller may not unshare (not their taught groups). */
  unshareableGroupIds: string[];
  /** Recent groups across collections; Share submenu shows only unshared ones. */
  recentGroups: GroupOption[];
  quickSharingGroupId: string | null;
  onOpenShare: () => void;
  onShareGroup: (groupId: string) => void;
  onUnshareGroup: (groupId: string) => void;
}

function groupsKey(groups: GroupOption[]): string {
  return groups.map((group) => `${group.id}:${group.name}`).join(',');
}

/** Memo comparator support: callbacks stay ignored, data inputs must match. */
export function sameShareCardState(prev: ShareCardControls, next: ShareCardControls): boolean {
  return (
    prev.quickSharingGroupId === next.quickSharingGroupId &&
    groupsKey(prev.sharedGroups) === groupsKey(next.sharedGroups) &&
    prev.unshareableGroupIds.join(',') === next.unshareableGroupIds.join(',') &&
    groupsKey(prev.recentGroups) === groupsKey(next.recentGroups)
  );
}

/** The props every collection card shares: selection, permissions and row actions. */
export interface CollectionCardBaseProps {
  isSelecting: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  t: ReturnType<typeof useTranslations>;
  canUpdate: boolean;
  canDelete: boolean;
  onEdit: () => void;
  share: ShareCardControls;
  onStats: () => void;
  onDelete: () => void;
  onSelect: () => void;
}

interface ShareMenuSubmenuProps {
  onOpenShare: () => void;
  recentGroups?: GroupOption[];
  sharedGroupIds?: string[];
  onShareGroup?: (groupId: string) => void;
  pendingGroupId?: string | null;
}

/**
 * The nested Share menu: first opens the full modal, then lists only recent
 * groups this item is not shared with yet. Selecting one shares in one click.
 */
export function ShareMenuSubmenu({
  onOpenShare,
  recentGroups,
  sharedGroupIds,
  onShareGroup,
  pendingGroupId,
}: ShareMenuSubmenuProps) {
  const t = useTranslations('ContentShare');
  const tCommon = useTranslations('Common');
  const shared = new Set(sharedGroupIds ?? []);
  const quickGroups = (recentGroups ?? []).filter((group) => !shared.has(group.id));

  return (
    <ActionMenuSub icon={Share2} label={tCommon('common_share')}>
      <ActionMenuItem icon={Settings2} onSelect={onOpenShare} className="min-h-11 sm:min-h-0">
        {t('share_choose_groups')}
      </ActionMenuItem>
      {quickGroups.length > 0 && <DropdownMenuSeparator />}
      {quickGroups.map((group) => {
        const isPending = pendingGroupId === group.id;
        return (
          <ActionMenuItem
            key={group.id}
            icon={null}
            onSelect={() => {
              if (!isPending) onShareGroup?.(group.id);
            }}
            className="min-h-11 sm:min-h-0"
          >
            {/* The coloured group avatar carries identity in place of a menu icon. */}
            <span className="flex min-w-0 items-center gap-2">
              <GroupMonogram group={group} className="size-5 text-[10px]" />
              <span className="truncate">{group.name}</span>
              {isPending && (
                <Loader2
                  className="size-3 shrink-0 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              )}
            </span>
          </ActionMenuItem>
        );
      })}
    </ActionMenuSub>
  );
}

export interface SharedGroupAvatarsProps {
  targetName: string;
  groups: GroupOption[];
  /** Present only when this viewer may unshare from at least one group. */
  onUnshare?: (groupId: string) => void;
  /** Resolved groups the viewer cannot unshare; they keep a static avatar. */
  unshareableGroupIds?: readonly string[];
}

/* eslint-disable jsx-a11y/prefer-tag-over-role -- the static monogram avatar is a styled span with initials, not an image. */
/**
 * The groups an item is currently shared with: up to five overlapping avatars
 * at rest, spreading on hover/focus so each opens its own unshare confirmation.
 * A viewer who cannot unshare (read-only or not the group's teacher) sees a
 * non-interactive labelled avatar instead. The container keeps the expanded
 * width so the stack never shifts the footer.
 */
export function SharedGroupAvatars({
  targetName,
  groups,
  onUnshare,
  unshareableGroupIds,
}: SharedGroupAvatarsProps) {
  const t = useTranslations('ContentShare');
  const visibleGroups = groups.slice(0, MAX_SHARED_GROUP_AVATARS);
  if (visibleGroups.length === 0) return null;

  const unshareable = new Set(unshareableGroupIds ?? []);
  const expandedWidth =
    visibleGroups.length * AVATAR_SIZE_PX + Math.max(0, visibleGroups.length - 1) * AVATAR_GAP_PX;

  return (
    <div
      className="flex shrink-0 items-center"
      style={{ width: `${expandedWidth}px` }}
      data-slot="shared-group-stack"
    >
      {visibleGroups.map((group, index) => {
        const avatar = getAvatarColors(group.id);
        const overlap = index > 0 && '-ml-2 group-hover:ml-1 group-focus-within:ml-1';
        const canUnshare = Boolean(onUnshare) && !unshareable.has(group.id);

        return (
          <Tooltip key={group.id}>
            <TooltipTrigger asChild>
              {canUnshare ? (
                <button
                  type="button"
                  aria-label={t('unshare_group_aria', { name: targetName, group: group.name })}
                  aria-haspopup="dialog"
                  style={avatar}
                  onClick={(event) => {
                    event.stopPropagation();
                    onUnshare?.(group.id);
                  }}
                  className={cn(
                    'relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[10px] font-semibold tracking-tight shadow-sm ring-2 ring-card transition-[margin-left] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    overlap,
                  )}
                >
                  <span aria-hidden="true">{groupInitials(group.name)}</span>
                </button>
              ) : (
                <span
                  role="img"
                  aria-label={t('shared_group_aria', { group: group.name })}
                  style={avatar}
                  className={cn(
                    'relative flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold tracking-tight shadow-sm ring-2 ring-card transition-[margin-left] duration-200',
                    overlap,
                  )}
                >
                  <span aria-hidden="true">{groupInitials(group.name)}</span>
                </span>
              )}
            </TooltipTrigger>
            <TooltipContent side="top">
              {canUnshare
                ? t('unshare_group_tooltip', { group: group.name })
                : t('shared_group_tooltip', { group: group.name })}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
/* eslint-enable jsx-a11y/prefer-tag-over-role */
