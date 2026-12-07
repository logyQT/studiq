'use client';

import { Button } from '@studiq/ui';
import { ArrowRight, Eye } from 'lucide-react';
import type { ReactNode } from 'react';

interface CardOpenButtonProps {
  /** Where the card goes: its own page. */
  onOpen: () => void;
  /** The caller may edit the row, so the button offers the page that manages it. */
  canUpdate: boolean;
  manageLabel: ReactNode;
  /** What the same place is called when the caller can only read it. */
  readLabel: ReactNode;
}

/** The card footer's link to the row's own page, with the kit's arrow or eye. */
export function CardOpenButton({ onOpen, canUpdate, manageLabel, readLabel }: CardOpenButtonProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="ml-auto shrink-0 gap-1.5 text-primary hover:text-primary hover:bg-primary/10 font-semibold px-2 -mr-2 transition-colors"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      {canUpdate ? manageLabel : readLabel}
      {canUpdate ? <ArrowRight className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
    </Button>
  );
}
