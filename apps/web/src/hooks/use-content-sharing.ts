'use client';

import type { QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ShareCardControls } from '@/components/sharing/share-card-controls';
import type { ShareVisibility, ShareableContent } from '@/components/sharing/share-types';
import { useAuth } from '@/components/providers/AuthProvider';
import type { GroupOption } from '@/hooks/use-group-options';
import { useApiMutation } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { apiPut } from '@/lib/api';
import { saveFailureMessage } from '@/lib/error-messages';

const RECENT_STORAGE_PREFIX = 'studiq:recent-shared-groups';
const RECENT_LIMIT = 4;
const EMPTY_GROUPS: GroupOption[] = [];

function recentStorageKey(orgId: string | null | undefined, userId: string): string {
  return `${RECENT_STORAGE_PREFIX}:${orgId ?? 'personal'}:${userId}`;
}

function readRecentGroupIds(key: string | null): string[] {
  if (!key || typeof window === 'undefined') return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((value): value is string => typeof value === 'string');
  } catch {
    return [];
  }
}

function writeRecentGroupIds(key: string, groupIds: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(groupIds));
  } catch {
    // The quick actions still work for this mount when storage is unavailable.
  }
}

export interface UseContentSharingOptions<T extends ShareableContent> {
  /** Collection root, e.g. `/api/v1/flashcards/decks`. */
  url: string;
  invalidateKeys: QueryKey[];
  /** Loaded rows seed the recent groups until this browser records a share. */
  items: T[];
  /** Groups the caller teaches, in the active organization. */
  groups?: GroupOption[];
  /** All visible groups, used to name groups a card is shared with. */
  groupDirectory?: GroupOption[];
}

/**
 * State for the dedicated Share flow on a content collection: the modal/drawer
 * target, its save mutation, and the one-click hover actions for recent groups.
 * Recent group ids persist per user and active organization in localStorage.
 */
export function useContentSharing<T extends ShareableContent>({
  url,
  invalidateKeys,
  items,
  groups: optionGroups,
  groupDirectory,
}: UseContentSharingOptions<T>) {
  const t = useTranslations('ContentShare');
  const tErr = useTranslations('Errors');
  const { user } = useAuth();
  const { activeOrg } = useOrgs();
  const groups = optionGroups ?? EMPTY_GROUPS;
  const displayGroups = groupDirectory ?? groups;
  const storageKey = user ? recentStorageKey(activeOrg?.id, user.id) : null;

  const [storedRecentIds, setStoredRecentIds] = useState<string[]>(() =>
    readRecentGroupIds(storageKey),
  );
  useEffect(() => {
    setStoredRecentIds(readRecentGroupIds(storageKey));
  }, [storageKey]);

  const recentGroupIds = useMemo(() => {
    const known = new Set(groups.map((group) => group.id));
    const stored = storedRecentIds.filter((id) => known.has(id));
    const counts = new Map<string, number>();
    for (const item of items) {
      if (item.visibility !== 'group') continue;
      for (const groupId of item.groupIds ?? []) {
        if (known.has(groupId)) counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
      }
    }
    const used = [...counts.entries()].toSorted((a, b) => b[1] - a[1]).map(([groupId]) => groupId);
    return [...new Set([...stored, ...used])].slice(0, RECENT_LIMIT);
  }, [groups, items, storedRecentIds]);

  const recentGroups = useMemo(() => {
    const byId = new Map(groups.map((group) => [group.id, group] as const));
    return recentGroupIds
      .map((groupId) => byId.get(groupId))
      .filter((group): group is GroupOption => Boolean(group));
  }, [groups, recentGroupIds]);

  const rememberGroups = useCallback(
    (groupIds: string[]) => {
      if (!storageKey || groupIds.length === 0) return;
      setStoredRecentIds((previous) => {
        const next = [
          ...new Set(groupIds),
          ...previous.filter((id) => !groupIds.includes(id)),
        ].slice(0, RECENT_LIMIT);
        writeRecentGroupIds(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  const [target, setTarget] = useState<T | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [bodyKey, setBodyKey] = useState(0);
  const [shareError, setShareError] = useState<string | null>(null);
  const [quickPending, setQuickPending] = useState<{
    itemId: string;
    groupId: string;
  } | null>(null);
  const quickPendingRef = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [unshareTarget, setUnshareTarget] = useState<{
    item: T;
    group: GroupOption;
  } | null>(null);
  const [unshareOpen, setUnshareOpen] = useState(false);
  const unshareCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (closeTimer.current) clearTimeout(closeTimer.current);
      if (unshareCloseTimer.current) clearTimeout(unshareCloseTimer.current);
    },
    [],
  );

  const openShare = useCallback((item: T) => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setShareError(null);
    setTarget(item);
    setBodyKey((previous) => previous + 1);
    setDialogOpen(true);
  }, []);

  const handleOpenChange = useCallback((open: boolean) => {
    setDialogOpen(open);
    if (open) return;
    setShareError(null);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setTarget(null);
    }, 200);
  }, []);

  const writeMutation = useApiMutation<
    unknown,
    { id: string; visibility: ShareVisibility; groupIds: string[] }
  >({
    mutationFn: ({ id, visibility, groupIds }) => apiPut(`${url}/${id}`, { visibility, groupIds }),
    invalidateKeys,
  });

  const askUnshare = useCallback(
    (item: T, groupId: string) => {
      const group = groups.find((candidate) => candidate.id === groupId);
      if (!group) return;
      if (unshareCloseTimer.current) {
        clearTimeout(unshareCloseTimer.current);
        unshareCloseTimer.current = null;
      }
      setUnshareTarget({ item, group });
      setUnshareOpen(true);
    },
    [groups],
  );

  const handleUnshareOpenChange = useCallback((open: boolean) => {
    setUnshareOpen(open);
    if (open) return;
    if (unshareCloseTimer.current) clearTimeout(unshareCloseTimer.current);
    unshareCloseTimer.current = setTimeout(() => {
      unshareCloseTimer.current = null;
      setUnshareTarget(null);
    }, 200);
  }, []);

  const confirmUnshare = useCallback(async () => {
    const pending = unshareTarget;
    if (!pending) return;
    const remaining = (pending.item.groupIds ?? [])
      .filter((groupId) => groupId !== pending.group.id)
      .toSorted();
    try {
      await writeMutation.mutateAsync({
        id: pending.item.id,
        visibility: remaining.length > 0 ? 'group' : 'personal',
        groupIds: remaining,
      });
      toast.success(t('unshared_toast', { name: pending.item.name, group: pending.group.name }));
    } catch (error) {
      toast.error(saveFailureMessage(error, t('save_failed'), tErr));
    }
  }, [t, tErr, writeMutation, unshareTarget]);

  const submitShare = useCallback(
    async ({
      visibility,
      groupIds,
    }: {
      visibility: ShareVisibility;
      groupIds: string[];
    }): Promise<boolean> => {
      if (!target) return false;
      const nextGroupIds = visibility === 'group' ? [...new Set(groupIds)].toSorted() : [];
      if (visibility === 'group' && nextGroupIds.length === 0) {
        setShareError(t('groups_required'));
        return false;
      }

      setShareError(null);
      try {
        await writeMutation.mutateAsync({
          id: target.id,
          visibility,
          groupIds: nextGroupIds,
        });
        if (visibility === 'group') rememberGroups(nextGroupIds);
        toast.success(
          visibility === 'group'
            ? t('saved_shared_toast', { name: target.name, count: nextGroupIds.length })
            : t('saved_private_toast', { name: target.name }),
        );
        return true;
      } catch (error) {
        setShareError(saveFailureMessage(error, t('save_failed'), tErr));
        return false;
      }
    },
    [rememberGroups, t, tErr, target, writeMutation],
  );

  const quickShare = useCallback(
    async (item: T, groupId: string) => {
      const group = groups.find((candidate) => candidate.id === groupId);
      if (!group || quickPendingRef.current) return;
      const existing = item.visibility === 'group' ? (item.groupIds ?? []) : [];
      if (existing.includes(groupId)) return;
      const nextGroupIds = [...new Set([...existing, groupId])].toSorted();

      quickPendingRef.current = true;
      setQuickPending({ itemId: item.id, groupId });
      try {
        await writeMutation.mutateAsync({
          id: item.id,
          visibility: 'group',
          groupIds: nextGroupIds,
        });
        rememberGroups([groupId]);
        toast.success(t('quick_shared_toast', { name: item.name, group: group.name }));
      } catch (error) {
        toast.error(saveFailureMessage(error, t('save_failed'), tErr));
      } finally {
        quickPendingRef.current = false;
        setQuickPending(null);
      }
    },
    [groups, rememberGroups, t, tErr, writeMutation],
  );

  const cardControls = useCallback(
    (item: T): ShareCardControls => ({
      sharedGroups: displayGroups.filter((group) => item.groupIds?.includes(group.id)),
      recentGroups,
      quickSharingGroupId: quickPending?.itemId === item.id ? quickPending.groupId : null,
      onOpenShare: () => openShare(item),
      onShareGroup: (groupId) => void quickShare(item, groupId),
      onUnshareGroup: (groupId) => askUnshare(item, groupId),
    }),
    [askUnshare, displayGroups, openShare, quickPending, quickShare, recentGroups],
  );

  return {
    openShare,
    target,
    dialogOpen,
    bodyKey,
    groups,
    recentGroups,
    shareError,
    sharePending: writeMutation.isPending,
    onOpenChange: handleOpenChange,
    cardControls,
    submitShare,
    quickPending,
    quickShare,
    unshareTarget,
    unshareOpen,
    askUnshare,
    onUnshareOpenChange: handleUnshareOpenChange,
    confirmUnshare,
  };
}
