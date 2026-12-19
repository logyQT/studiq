'use client';

import { Card } from '@studiq/ui';
import { type ReactNode, useId } from 'react';
import { cn } from '@/lib/utils';

interface ContentFormCardProps {
  icon: ReactNode;
  children: ReactNode;
  contentClassName?: string;
}

/** The icon and name fields at the top of the deck and topic forms. */
export function ContentFormCard({ icon, children, contentClassName }: ContentFormCardProps) {
  return (
    <Card className="p-5 pb-3">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border/50 bg-muted/40 shadow-sm">
          {icon}
        </div>
        <div className={cn('flex-1', contentClassName)}>{children}</div>
      </div>
    </Card>
  );
}

interface ContentFormGradientIconProps {
  gradient: { from: string; to: string };
  /** Receives the `url(#id)` paint of this icon's own gradient. */
  children: (paint: string) => ReactNode;
}

/** The gradient-painted glyph that starts each content form. */
export function ContentFormGradientIcon({ gradient, children }: ContentFormGradientIconProps) {
  const id = useId();
  const paint = `url(#${id})`;
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={gradient.from} />
          <stop offset="100%" stopColor={gradient.to} />
        </linearGradient>
      </defs>
      {children(paint)}
    </svg>
  );
}
