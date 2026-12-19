'use client';

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { observeBarGeometry, resolveScrollContainer } from '@/lib/scroll-container';

interface ScrollportBottomBarProps {
  children: ReactNode;
}

/**
 * One fixed stack pinned to the dashboard scrollport's box. The bars it holds
 * stay in normal flow, so the back-to-top bar above the bulk action bar never
 * overlaps it, and neither bar paints over the sidebar.
 */
export function ScrollportBottomBar({ children }: ScrollportBottomBarProps) {
  const [geometry, setGeometry] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    const el = resolveScrollContainer();
    if (!el) return undefined;
    const observer = observeBarGeometry(el, setGeometry);
    window.addEventListener('resize', observer.measure);
    return () => {
      window.removeEventListener('resize', observer.measure);
      observer.stop();
    };
  }, []);

  // The first client frame waits for the scrollport's real box, so the stack
  // never flashes across the sidebar before the effect measures it.
  const style: CSSProperties = geometry
    ? { left: geometry.left, width: geometry.width }
    : { visibility: 'hidden' };

  return (
    <div
      data-scrollport-bottom-bar
      className="pointer-events-none fixed bottom-0 z-50 flex flex-col"
      style={style}
    >
      {children}
    </div>
  );
}
