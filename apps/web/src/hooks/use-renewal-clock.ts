'use client';

import { useEffect, useState } from 'react';

/** The current time, refreshed when the nearest renewal deadline arrives (#1322). */
export function useRenewalClock(deadlines: string[]): number {
  const key = deadlines.join('|');
  const [now, setNow] = useState(() => Date.now());
  const next = deadlines
    .map((deadline) => new Date(deadline).getTime())
    .filter((deadline) => deadline > now)
    .reduce<number | null>(
      (soonest, deadline) => (soonest === null || deadline < soonest ? deadline : soonest),
      null,
    );

  // A reload can bring a row whose deadline passed while the page held the old clock.
  useEffect(() => {
    setNow(Date.now());
    if (next === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), next - Date.now());
    return () => clearTimeout(timer);
  }, [key, next]);

  return now;
}
