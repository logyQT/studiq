'use client';

import { useEffect, useState } from 'react';

/**
 * The viewport width in pixels. The picker mounts from a click, so the client
 * already knows the width: the lazy initializer keeps a wide click from painting
 * the narrow surface for one frame. `null` is the server render, where no width
 * exists.
 */
export function useViewportWidth() {
  const [width, setWidth] = useState<number | null>(() =>
    typeof window === 'undefined' ? null : window.innerWidth,
  );

  useEffect(() => {
    const onChange = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onChange);
    onChange();
    return () => window.removeEventListener('resize', onChange);
  }, []);

  return width;
}
