'use client';

import { useTranslations } from 'next-intl';
import { DeleteConfirmDialog } from '@/components/shared/delete-confirm-dialog';

interface UnshareGroupConfirmDialogProps {
  open: boolean;
  itemName: string;
  groupName: string;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function UnshareGroupConfirmDialog({
  open,
  itemName,
  groupName,
  onOpenChange,
  onConfirm,
}: UnshareGroupConfirmDialogProps) {
  const t = useTranslations('ContentShare');
  const tCommon = useTranslations('Common');

  return (
    <DeleteConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
      title={t('unshare_confirm_title')}
      description={t('unshare_confirm_desc', { name: itemName, group: groupName })}
      cancelText={tCommon('common_cancel')}
      confirmText={t('unshare_confirm_action')}
    />
  );
}
