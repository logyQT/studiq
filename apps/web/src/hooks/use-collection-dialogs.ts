'use client';

import type { ShareableContent } from '@/components/sharing/share-types';
import { useContentSharing, type UseContentSharingOptions } from '@/hooks/use-content-sharing';
import { useDialogTarget } from '@/hooks/use-dialog-target';

/** Share state plus the item-stats dialog target for one collection screen. */
export function useCollectionDialogs<T extends ShareableContent>(
  options: UseContentSharingOptions<T>,
) {
  const sharing = useContentSharing<T>(options);
  const stats = useDialogTarget<T>();
  return { sharing, stats };
}
