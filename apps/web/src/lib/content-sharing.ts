import type { GroupOption } from '@/hooks/use-group-options';
import type { ShareableContent, ShareVisibility } from '@/components/sharing/share-types';

const RECENT_STORAGE_PREFIX = 'studiq:recent-shared-groups';
export const RECENT_LIMIT = 4;

function groupIdsOf(item: ShareableContent): string[] {
  return item.groupIds ? item.groupIds : [];
}

export function recentStorageKey(orgId: string | null | undefined, userId: string): string {
  const scope = orgId ? orgId : 'personal';
  return `${RECENT_STORAGE_PREFIX}:${scope}:${userId}`;
}

export function resolveRecentGroupIds(
  storedRecentIds: readonly string[],
  groups: readonly GroupOption[],
  items: readonly ShareableContent[],
): string[] {
  const known = new Set(groups.map((group) => group.id));
  const stored = storedRecentIds.filter((id) => known.has(id));
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.visibility !== 'group') continue;
    for (const groupId of groupIdsOf(item)) {
      if (known.has(groupId)) counts.set(groupId, (counts.get(groupId) || 0) + 1);
    }
  }
  const used = [...counts.entries()].toSorted((a, b) => b[1] - a[1]).map(([groupId]) => groupId);
  return [...new Set([...stored, ...used])].slice(0, RECENT_LIMIT);
}

export function mergeRecentGroupIds(
  previous: readonly string[],
  groupIds: readonly string[],
): string[] {
  return [...new Set(groupIds), ...previous.filter((id) => !groupIds.includes(id))].slice(
    0,
    RECENT_LIMIT,
  );
}

export interface ShareWritePlan {
  id: string;
  visibility: ShareVisibility;
  groupIds: string[];
}

export function planUnshare(item: ShareableContent, groupId: string): ShareWritePlan {
  const remaining = groupIdsOf(item)
    .filter((id) => id !== groupId)
    .toSorted();
  return {
    id: item.id,
    visibility: remaining.length > 0 ? 'group' : 'personal',
    groupIds: remaining,
  };
}

export function planQuickShare(item: ShareableContent, groupId: string): ShareWritePlan {
  const existing = item.visibility === 'group' ? groupIdsOf(item) : [];
  return {
    id: item.id,
    visibility: 'group',
    groupIds: [...new Set([...existing, groupId])].toSorted(),
  };
}

export interface SharedGroupResolution {
  sharedGroups: GroupOption[];
  unshareableGroupIds: string[];
}

export function resolveSharedGroups(
  groupIds: readonly string[] | undefined,
  displayGroups: readonly GroupOption[],
  shareableGroups: readonly GroupOption[],
): SharedGroupResolution {
  const shareableIds = new Set(shareableGroups.map((group) => group.id));
  const sharedGroups = displayGroups.filter((group) => groupIds?.includes(group.id));
  const unshareableGroupIds = sharedGroups
    .filter((group) => !shareableIds.has(group.id))
    .map((group) => group.id);
  return { sharedGroups, unshareableGroupIds };
}
