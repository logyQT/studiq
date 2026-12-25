'use client';

import { Card } from '@studiq/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface AssignmentCardProps {
  href: string;
  title: string;
  badge?: ReactNode;
  description?: string | null;
  meta?: ReactNode;
  className?: string;
  children?: ReactNode;
}

/**
 * One assignment row shared by the teacher and student lists: a single link over
 * a bordered card, the title with its status badge, an optional description, the
 * status-specific body and the metadata line.
 */
export function AssignmentCard({
  href,
  title,
  badge,
  description,
  meta,
  className,
  children,
}: AssignmentCardProps) {
  return (
    <Link
      href={href}
      className="group block h-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <Card
        className={cn(
          'flex h-full flex-col gap-3 p-5 transition-colors hover:bg-accent/50 group-hover:bg-accent/50 group-focus-visible:bg-accent/50',
          className,
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold leading-tight tracking-tight">{title}</h3>
          {badge}
        </div>
        {description && <p className="line-clamp-1 text-sm text-muted-foreground">{description}</p>}
        {children}
        {meta && (
          <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
            {meta}
          </div>
        )}
      </Card>
    </Link>
  );
}
