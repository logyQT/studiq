'use client';

import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@studiq/ui';
import type { ComponentProps, ReactNode } from 'react';

interface BottomDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  onOpenAutoFocus?: ComponentProps<typeof DrawerContent>['onOpenAutoFocus'];
  onCloseAutoFocus?: ComponentProps<typeof DrawerContent>['onCloseAutoFocus'];
}

/**
 * The bottom sheet shared by the content forms and the member picker. It holds 95 dvh, with a
 * fixed header and a flex body that its caller scrolls above a pinned footer.
 */
export function BottomDrawer({
  open,
  onOpenChange,
  title,
  description,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: BottomDrawerProps) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
      <DrawerContent
        className="flex flex-col overflow-clip"
        style={{ height: '95dvh', maxHeight: '95dvh' }}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DrawerHeader>
          <DrawerTitle>{title}</DrawerTitle>
          <DrawerDescription>{description}</DrawerDescription>
        </DrawerHeader>
        {children}
      </DrawerContent>
    </Drawer>
  );
}
