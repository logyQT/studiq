'use client';

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@studiq/ui';
import type { ReactNode } from 'react';
import { BottomDrawer } from '@/components/shared/bottom-drawer';
import { useMediaQuery } from '@/hooks/use-media-query';
import { cn } from '@/lib/utils';

const DESKTOP_QUERY = '(min-width: 1024px)';

interface ContentFormDialogShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  /** Extra classes for the desktop dialog surface. */
  contentClassName?: string;
}

/**
 * Content forms use the centered dialog from `lg` and a bottom drawer below it, matching
 * `CreateCardDialog`. The drawer holds 95 dvh: the body scrolls while the footer stays in view.
 * The server render takes the drawer branch, then the media query resolves the real viewport.
 */
export function ContentFormDialogShell({
  open,
  onOpenChange,
  title,
  description,
  children,
  contentClassName,
}: ContentFormDialogShellProps) {
  const isDesktop = useMediaQuery(DESKTOP_QUERY);

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className={contentClassName}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <BottomDrawer open={open} onOpenChange={onOpenChange} title={title} description={description}>
      <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">{children}</div>
    </BottomDrawer>
  );
}

interface ContentFormBodyProps {
  className?: string;
  children: ReactNode;
}

/**
 * The scrolling field area between the header and the pinned footer. In the drawer it fills the
 * space above the footer; in the desktop dialog it keeps its natural height.
 */
export function ContentFormBody({ className, children }: ContentFormBodyProps) {
  return (
    <div
      className={cn(
        'group-data-[vaul-drawer-direction=bottom]/drawer-content:-mx-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:min-h-0 group-data-[vaul-drawer-direction=bottom]/drawer-content:flex-1 group-data-[vaul-drawer-direction=bottom]/drawer-content:overflow-y-auto group-data-[vaul-drawer-direction=bottom]/drawer-content:px-1',
        className,
      )}
    >
      {children}
    </div>
  );
}
