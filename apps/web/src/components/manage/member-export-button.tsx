'use client';

import { Button } from '@studiq/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { usePermission } from '@/hooks/use-permission';
import { downloadResponse } from '@/lib/download';

/** Downloads the member list with the filters of the page (#1348). */
export function MemberExportButton({ params }: { params: URLSearchParams }) {
  const t = useTranslations('ManageMembersPage');
  const permission = usePermission();
  const [exporting, setExporting] = useState(false);

  // The list admits more callers than the file does.
  if (!permission('org.member.manage')) return null;

  // A fetch instead of a plain link: a refusal has to be a message on this page, not a JSON
  // document that replaces it.
  async function handleExport() {
    setExporting(true);
    try {
      const res = await fetch(`/api/v1/organization/members/export?${params.toString()}`);
      if (!res.ok) {
        toast.error(res.status === 422 ? t('export_too_large') : t('export_failed'));
        return;
      }
      await downloadResponse(res, 'members.csv');
    } catch {
      toast.error(t('export_failed'));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Button variant="outline" onClick={() => void handleExport()} disabled={exporting}>
      <Download data-icon="inline-start" /> {t('export_csv')}
    </Button>
  );
}
