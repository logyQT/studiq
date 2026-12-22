'use client';

import { Button, HoverCard, HoverCardContent, HoverCardTrigger } from '@studiq/ui';
import { Eye } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { HeldNotice } from '@/components/shared/held-notice';

interface BankStateLineProps {
  heldCount: number;
  heldUntil: string | null;
  readOnly: boolean;
  t: ReturnType<typeof useTranslations>;
}

/**
 * The state of a bank as one quiet line under its name (#1189). The held count and its date are
 * plain text (R14). Only the explanation of the view-only state opens on demand.
 */
export function BankStateLine({ heldCount, heldUntil, readOnly, t }: BankStateLineProps) {
  const [open, setOpen] = useState(false);
  const detailId = useId();

  if (heldCount <= 0 && !readOnly) return null;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <HeldNotice inline heldCount={heldCount} heldUntil={heldUntil} />
      {readOnly && (
        // Hover and focus open the card; the click covers touch and Enter, which hover does not.
        <HoverCard open={open} onOpenChange={setOpen} openDelay={0} closeDelay={150}>
          <HoverCardTrigger asChild>
            {/* 44 px to tap; the negative margin keeps the line as low as its text. */}
            <Button
              variant="link"
              className="-my-2.5 h-11 gap-2 p-0 font-normal text-muted-foreground underline decoration-dotted has-[>svg]:px-0"
              aria-expanded={open}
              aria-describedby={open ? detailId : undefined}
              onClick={() => setOpen(true)}
            >
              <Eye className="h-4 w-4" aria-hidden="true" />
              {t('read_only_label')}
            </Button>
          </HoverCardTrigger>
          <HoverCardContent
            id={detailId}
            align="start"
            // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- Radix renders a portal div.
            role="dialog"
            aria-label={t('read_only_label')}
            className="p-3 text-sm"
          >
            {t('read_only_notice')}
          </HoverCardContent>
        </HoverCard>
      )}
    </div>
  );
}
