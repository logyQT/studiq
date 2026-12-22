'use client';

import type { ReactNode } from 'react';
import { CardOpenButton } from '@/components/shared/card-open-button';
import { ResourceCountBadge } from '@/components/shared/resource-count-badge';

interface CardFooterProps {
  /** The resource count line already translated by the card. */
  count: ReactNode;
  /** Shared-group avatars shown beside the count. */
  avatars?: ReactNode;
  /** Secondary detail beside the count, for example the quiz update date. */
  detail?: ReactNode;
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
 * The desktop card footer: the resource count badge, optional shared-group
 * avatars and detail, and the open control. Decks, topics, banks and quizzes
 * share it so the count stays in the same place on every collection card.
 */
export function CardFooter({ count, avatars, detail, action, open }: CardFooterProps) {
  return (
    <div className="mt-auto space-y-2 pt-1">
      {avatars && <div className="flex min-w-0 items-center">{avatars}</div>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ResourceCountBadge>{count}</ResourceCountBadge>
          {detail}
        </div>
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
