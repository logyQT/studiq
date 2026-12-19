import type { Topic } from '@studiq/server/models/topic.model';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { topicKeys } from '@/lib/query-keys';

/**
 * The topic whose cards are open: the one the user picked in the list, or the one the
 * address names (`?topic=`), as a search result links it (#1327). A linked topic can be
 * outside the loaded page of the list, so it is then read by its id. The link wins over
 * a stale pick, and closing it is local until the address updates.
 */
export function useViewedTopic(listed: Topic[]) {
  const router = useRouter();
  const pathname = usePathname();
  const linkedId = useSearchParams().get('topic');
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [dismissedLinkedId, setDismissedLinkedId] = useState<string | null>(null);
  const openLinkedId = linkedId && linkedId !== dismissedLinkedId ? linkedId : null;
  const viewedId = openLinkedId ?? pickedId;
  const inList = listed.find((topic) => topic.id === viewedId);
  const { data: fetched, isError: fetchFailed } = useApiQuery<Topic>({
    queryKey: topicKeys.detail(viewedId, activeOrg?.id),
    url: `/api/v1/topics/${encodeURIComponent(viewedId ?? '')}`,
    enabled: !!viewedId && !inList && !orgsPending,
  });

  useEffect(() => {
    if (!linkedId) setDismissedLinkedId(null);
  }, [linkedId]);

  useEffect(() => {
    if (!fetchFailed || !viewedId || inList) return;
    setPickedId(null);
    if (linkedId) {
      setDismissedLinkedId(linkedId);
      router.replace(pathname);
    }
  }, [fetchFailed, viewedId, inList, linkedId, router, pathname]);

  function close() {
    setPickedId(null);
    if (linkedId) {
      setDismissedLinkedId(linkedId);
      router.replace(pathname);
    }
  }

  return { viewedId, viewed: inList ?? fetched, view: setPickedId, close };
}
