'use client';

import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { formatDateTime } from '@/lib/datetime';

/** `renewableAt` is the server's deadline, so this control never rebuilds the cooldown. */
export function RenewInvitationButton({
  renewableAt,
  coolingDown,
  busy,
  onRenew,
}: {
  renewableAt: string;
  coolingDown: boolean;
  busy: boolean;
  onRenew: () => void;
}) {
  const t = useTranslations('InvitationRenewal');
  const locale = useLocale();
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
        {t('cooldown', { time: formatDateTime(renewableAt, locale) })}
      </TooltipContent>
    </Tooltip>
  );
}
