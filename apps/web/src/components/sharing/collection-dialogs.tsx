'use client';

import type { GroupOption } from '@/hooks/use-group-options';
import type { useContentSharing } from '@/hooks/use-content-sharing';
import type { useDialogTarget } from '@/hooks/use-dialog-target';
import { ContentShareDialog } from '@/components/sharing/content-share-dialog';
import type { ShareKind, ShareableContent } from '@/components/sharing/share-types';
import { UnshareGroupConfirmDialog } from '@/components/sharing/unshare-group-confirm-dialog';
import { CollectionStatsDialog } from '@/components/stats/collection-stats-dialog';

interface CollectionDialogsProps<T extends ShareableContent> {
  kind: ShareKind;
  sharing: ReturnType<typeof useContentSharing<T>>;
  stats: ReturnType<typeof useDialogTarget<T>>;
  groups: GroupOption[];
  countOf: (item: T) => number;
  countLabel: (item: T) => string;
  updatedAtOf?: (item: T) => string | undefined;
}

/** The Share, Stats and unshare-confirm dialogs every collection screen owns. */
export function CollectionDialogs<T extends ShareableContent>({
  kind,
  sharing,
  stats,
  groups,
  countOf,
  countLabel,
  updatedAtOf,
}: CollectionDialogsProps<T>) {
  return (
    <>
      {sharing.target && (
        <ContentShareDialog
          kind={kind}
          item={sharing.target}
          countLabel={countLabel(sharing.target)}
          open={sharing.dialogOpen}
          bodyKey={sharing.bodyKey}
          groups={sharing.groups}
          recentGroups={sharing.recentGroups}
          pending={sharing.sharePending}
          error={sharing.shareError}
          onOpenChange={sharing.onOpenChange}
          onSubmit={sharing.submitShare}
        />
      )}

      {stats.target && (
        <CollectionStatsDialog
          kind={kind}
          item={{
            id: stats.target.id,
            name: stats.target.name,
            count: countOf(stats.target),
            visibility: stats.target.visibility,
            groupIds: stats.target.groupIds,
            updatedAt: updatedAtOf?.(stats.target),
          }}
          open={stats.open}
          groups={groups}
          onOpenChange={stats.onOpenChange}
        />
      )}

      {sharing.unshareTarget && (
        <UnshareGroupConfirmDialog
          open={sharing.unshareOpen}
          itemName={sharing.unshareTarget.item.name}
          groupName={sharing.unshareTarget.group.name}
          onOpenChange={sharing.onUnshareOpenChange}
          onConfirm={() => void sharing.confirmUnshare()}
        />
      )}
    </>
  );
}
