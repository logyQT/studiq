'use client';

import { useEffect, useState } from 'react';

/**
 * The current time, refreshed when the nearest renewal deadline arrives. A
 * control that becomes possible later is then usable without a reload, and an
 * idle page runs no poll: one timer, set for the nearest instant (#1322).
 */
export function useRenewalClock(deadlines: string[]): number {
  const [now, setNow] = useState(() => Date.now());
  const key = deadlines.join('|');
  const next = deadlines
    .map((deadline) => new Date(deadline).getTime())
    .filter((deadline) => deadline > now)
    .reduce<number | null>(
      (soonest, deadline) => (soonest === null || deadline < soonest ? deadline : soonest),
      null,
    );

  // A reload can bring a row whose deadline passed while this page held the old
  // clock, so the time is read again whenever the set of deadlines changes.
  useEffect(() => {
    setNow(Date.now());
  }, [key]);

  useEffect(() => {
    if (next === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now());
    return () => clearTimeout(timer);
  }, [next]);

  return now;
}
