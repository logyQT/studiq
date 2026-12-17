import type { Topic } from '@studiq/server/models/topic.model';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { topicKeys } from '@/lib/query-keys';

/**
 * The topic whose cards are open: the one the user picked in the list, or the one the
 * address names (`?topic=`), as a search result links it (#1327). A linked topic can be
 * outside the loaded page of the list, so it is then read by its id.
 */
export function useViewedTopic(listed: Topic[]) {
  const router = useRouter();
  const pathname = usePathname();
  const linkedId = useSearchParams().get('topic');
  const { activeOrg } = useOrgs();
  const [pickedId, view] = useState<string | null>(null);
  const viewedId = pickedId ?? linkedId;
  const inList = listed.find((topic) => topic.id === viewedId);
  const { data: fetched } = useApiQuery<Topic>({
    queryKey: topicKeys.detail(viewedId, activeOrg?.id),
    url: `/api/v1/topics/${viewedId}`,
    enabled: !!viewedId && !inList,
  });

  function close() {
    view(null);
    if (linkedId) router.replace(pathname);
  }

  return { viewedId, viewed: inList ?? fetched, view, close };
}
