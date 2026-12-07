'use client';

import { ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { ActionMenu, ActionMenuItem } from '@/components/shared/action-menu/action-menu';

interface RoleRowActionsProps {
  roleName: string;
  /** A system role answers `403 FORBIDDEN` to a delete, so its menu omits it. */
  isSystem: boolean;
  t: ReturnType<typeof useTranslations>;
  onPermissions: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

/**
 * The row's one action menu, through the app-wide kit (#1771, #1804). Each item
 * only names the screen state change; the dialogs live on the page, so no
 * `DialogTrigger` sits inside a menu item.
 */
export function RoleRowActions({
  roleName,
  isSystem,
  t,
  onPermissions,
  onEdit,
  onDelete,
}: RoleRowActionsProps) {
  return (
    <ActionMenu
      t={t}
      srLabel={{ k: 'more_actions_for', values: { name: roleName } }}
      // The cell is `align-top`; the 6 px lift centres the 32 px trigger on the
      // row's first text line instead of on the two-line name block.
      className="-mt-1.5"
      edit={{ label: t('common_edit'), onSelect: onEdit }}
      actions={
        <ActionMenuItem icon={ShieldCheck} onSelect={onPermissions}>
          {t('menu_permissions')}
        </ActionMenuItem>
      }
      deleteAction={isSystem ? undefined : { label: t('common_delete'), onSelect: onDelete }}
    />
  );
}
