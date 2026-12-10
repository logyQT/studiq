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
  // `aria-disabled`, not `disabled`: the control stays focusable, so the tooltip that states
  // the reason opens for the keyboard as well as the pointer.
  const blocked = busy || coolingDown;
  const button = (
    <Button
      variant="ghost"
      size="sm"
      aria-disabled={blocked || undefined}
      className={blocked ? 'cursor-not-allowed opacity-50' : undefined}
      onClick={() => {
        if (!blocked) onRenew();
      }}
    >
      {t('action')}
    </Button>
  );
  if (!coolingDown) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>
        {t('cooldown', {
          time: formatDateTime(invitationRenewableAt(expiresAt).toISOString(), locale),
        })}
      </TooltipContent>
    </Tooltip>
  );
}
