'use client';

import type { ReactNode } from 'react';
import { CardOpenButton } from '@/components/shared/card-open-button';
import { ResourceCountBadge } from '@/components/shared/resource-count-badge';

interface CardFooterProps {
  /** The resource count line already translated by the card. */
  count: ReactNode;
  /** Content above the count row: shared-group avatars or the update date. */
  meta?: ReactNode;
  /** A custom trailing control instead of the shared open button. */
  action?: ReactNode;
  /** The shared open button: read-only viewers see the read label. */
  open?: {
    canUpdate: boolean;
    manageLabel: string;
    readLabel: string;
    onOpen: () => void;
  };
}

/**
 * The desktop card footer: optional metadata (shared-group avatars or the quiz
 * update date) above the count and open control. Decks, topics, banks and
 * quizzes share it so the count stays on the action row of every collection
 * card.
 */
export function CardFooter({ count, meta, action, open }: CardFooterProps) {
  return (
    <div className="mt-auto space-y-2 pt-1">
      {meta && <div className="flex min-w-0 items-center">{meta}</div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ResourceCountBadge>{count}</ResourceCountBadge>
        {open ? (
          <CardOpenButton
            canUpdate={open.canUpdate}
            manageLabel={open.manageLabel}
            readLabel={open.readLabel}
            onOpen={open.onOpen}
          />
        ) : (
          action
        )}
      </div>
    </div>
  );
}
