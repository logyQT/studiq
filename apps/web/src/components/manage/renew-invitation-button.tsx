'use client';

import { invitationRenewableAt } from '@studiq/server/lib/invitation-renewal';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateTime } from '@/lib/datetime';

/** Renewals of an invitation sent a moment ago are refused: the control says so up front (#1322). */
export function isInvitationCoolingDown(expiresAt: string): boolean {
  return invitationRenewableAt(expiresAt).getTime() > Date.now();
}

export function RenewInvitationButton({
  expiresAt,
  busy,
  onRenew,
}: {
  expiresAt: string;
  busy: boolean;
  onRenew: () => void;
}) {
  const t = useTranslations('InvitationRenewal');
  const locale = useLocale();
  const coolingDown = isInvitationCoolingDown(expiresAt);
  const button = (
    <Button variant="ghost" size="sm" onClick={onRenew} disabled={busy || coolingDown}>
      {t('action')}
    </Button>
  );
  if (!coolingDown) return button;
  return (
    <Tooltip>
      {/* A disabled button takes no pointer events, so the span carries the tooltip. */}
      <TooltipTrigger asChild>
        <span className="inline-block">{button}</span>
      </TooltipTrigger>
      <TooltipContent>
        {t('cooldown', {
          time: formatDateTime(invitationRenewableAt(expiresAt).toISOString(), locale),
        })}
      </TooltipContent>
    </Tooltip>
  );
}
