'use client';

import { Badge } from '@studiq/ui';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type ResourceCountBadgeSize = 'row' | 'card';

interface ResourceCountBadgeProps {
  /** The translated count line, for example “3 flashcards”. */
  children: ReactNode;
  /** `row` is the compact mobile row; `card` is the desktop card footer. */
  size?: ResourceCountBadgeSize;
}

/**
 * The resource count on a collection card. Decks, topics, question banks and
 * quizzes show the same badge in the mobile row and the desktop footer.
 */
export function ResourceCountBadge({ children, size = 'card' }: ResourceCountBadgeProps) {
  return (
    <Badge
      variant="secondary"
      className={cn(
        'border-transparent font-medium text-secondary-foreground shadow-none',
        size === 'row'
          ? 'bg-secondary/40 px-1.5 py-0.5 text-[11px] leading-none hover:bg-secondary/40'
          : 'bg-secondary/50 px-2.5 py-0.5 hover:bg-secondary/70',
      )}
    >
      {children}
    </Badge>
  );
}
