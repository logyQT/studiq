'use client';

import { Button } from '@studiq/ui';
import { Plus } from 'lucide-react';

interface MobileCreateFabProps {
  /** The action's own word; it is also the button's accessible name. */
  label: string;
  onCreate: () => void;
}

/**
 * The phone create control of a surface that already has an action menu: a
 * 56 px primary button in the bottom-right corner, below `sm` only (#1802).
 *
 * One tap runs the create action — no burst and no intermediate choice. The
 * caller hides it while a selection is active, so it never competes with the
 * bulk bar that sits in the same corner.
 */
export function MobileCreateFab({ label, onCreate }: MobileCreateFabProps) {
  return (
    <Button
      type="button"
      onClick={onCreate}
      aria-label={label}
      data-mobile-create
      className="fixed bottom-6 right-6 z-50 size-14 rounded-full shadow-lg sm:hidden"
    >
      <Plus className="size-6" aria-hidden="true" />
    </Button>
  );
}
