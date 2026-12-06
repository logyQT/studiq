'use client';

import { useEffect, useState } from 'react';

/**
 * Whether `query` matches. The picker mounts with the members section, so the
 * lazy initializer only avoids a first frame with no answer: `null` is a server
 * render, which never mounts the open picker.
 */
export function useMediaQuery(query: string): boolean | null {
  const [matches, setMatches] = useState<boolean | null>(() =>
    typeof window === 'undefined' ? null : window.matchMedia(query).matches,
  );

  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    list.addEventListener('change', onChange);
    onChange();
    return () => list.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}
