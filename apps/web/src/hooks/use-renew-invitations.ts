'use client';

import type { RenewInvitationsResult } from '@studiq/server/services/invitation.service';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { apiPost } from '@/lib/api';

/** The selection of the invitation table and the renewal of one or many rows (#1322). */
export function useRenewInvitations(selectable: string[], onRenewed: () => void) {
  const t = useTranslations('InvitationRenewal');
  const locale = useLocale() === 'en' ? 'en' : 'pl';
  const [checked, setChecked] = useState<string[]>([]);
  const [renewing, setRenewing] = useState(false);
  // A row that a search or a reload removed from the table is not selected.
  const selected = selectable.filter((id) => checked.includes(id)).slice(0, 100);

  async function run(request: () => Promise<RenewInvitationsResult>) {
    setRenewing(true);
    try {
      const { renewed, skipped } = await request();
      if (renewed.length > 0) toast.success(t('done', { count: renewed.length }));
      if (skipped.length > 0) toast.warning(t('skipped', { count: skipped.length }));
      setChecked([]);
      onRenewed();
    } catch {
      toast.error(t('failed'));
    } finally {
      setRenewing(false);
    }
  }

  return {
    selected,
    renewing,
    toggle: (id: string) =>
      setChecked((prev) =>
        prev.includes(id) ? prev.filter((other) => other !== id) : [...prev, id],
      ),
    renewOne: (id: string) =>
      run(() => apiPost(`/api/v1/organization/invites/${id}/renew`, { locale })),
    renewSelected: () =>
      run(() => apiPost('/api/v1/organization/invites/renew', { ids: selected, locale })),
  };
}
