'use client';

import { useEffect, useState } from 'react';

/**
 * How long a page holds its content behind its own reads on a first visit (#1891).
 *
 * A `loading.tsx` boundary ends when the RSC payload lands, not when the data
 * does, so a page still needs its own hold. 300 ms is the point where a pending
 * read stops being "about to arrive": on `/app` the stats read lands in ~120 ms
 * and the assignments read in ~800 ms, so holding until every read settles
 * would blank readable content behind the slowest card. Past the deadline the
 * page renders what it has and each pending card keeps its own placeholder.
 */
const CONTENT_GATE_DEADLINE_MS = 300;

/**
 * `true` when the page may render its content: at once when nothing is pending,
 * and at the deadline when a read is still out.
 *
 * The deadline is spent once per mount, so a background refetch never hides
 * content the user can already read. A new read with no data at all (an org
 * switch changes the query key) does close the gate again and gets its own
 * deadline.
 */
export function useContentGate(pending: boolean): boolean {
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    const deadline = pending
      ? setTimeout(() => setExpired(true), CONTENT_GATE_DEADLINE_MS)
      : undefined;
    return () => clearTimeout(deadline);
  }, [pending]);

  return !pending || expired;
}
