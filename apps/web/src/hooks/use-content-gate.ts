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

/** What the gate knows about one key: when it expired, and whether it was shown. */
export interface GateMemory {
  /** The key whose deadline ran out, or `null`. */
  expiredFor: string | null;
  /** The key whose content has been rendered at least once, or `null`. */
  shownFor: string | null;
}

/**
 * Whether the page may render content.
 *
 * Three ways in: nothing is pending, the key's deadline ran out, or this key has
 * already shown content. The third is what keeps a refetch from blanking a page
 * the user is reading — the first read can settle well inside the deadline, so
 * `expiredFor` never gets set and only "it was shown" can answer (#1897).
 */
export function contentGateVisible(pending: boolean, key: string, memory: GateMemory): boolean {
  return !pending || memory.expiredFor === key || memory.shownFor === key;
}

/**
 * `true` when the page may render its content: at once when nothing is pending,
 * at the deadline when a read is still out, and always again once this key has
 * shown content.
 *
 * `key` names the data the page is showing — the active org, in practice. A new
 * key with no data (an org switch) closes the gate and earns its own deadline.
 */
export function useContentGate(pending: boolean, key: string): boolean {
  const [expiredFor, setExpiredFor] = useState<string | null>(null);
  const [shownFor, setShownFor] = useState<string | null>(null);

  useEffect(() => {
    if (!pending) setShownFor(key);
  }, [pending, key]);

  useEffect(() => {
    if (!pending || shownFor === key) return undefined;
    const deadline = setTimeout(() => setExpiredFor(key), CONTENT_GATE_DEADLINE_MS);
    return () => clearTimeout(deadline);
  }, [pending, key, shownFor]);

  return contentGateVisible(pending, key, { expiredFor, shownFor });
}
