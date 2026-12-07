'use client';

import { Flag, Lock } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { ActionMenu, ActionMenuItem } from '@/components/shared/action-menu/action-menu';
import { cn } from '@/lib/utils';
import type { GroupSummary } from '@/lib/group-detail';

type Translator = ReturnType<typeof useTranslations>;

export interface GroupRowMenuProps {
  group: GroupSummary;
  t: Translator;
  /** The stacked row sizes every control to a 44 px touch target. */
  touch?: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /**
   * Present when the screen offers the report dialog. The dialog belongs to the
   * screen, so a caller that cannot open one passes nothing: a noop would ship
   * an item that does nothing, and the type makes the omission deliberate.
   */
  onReport?: () => void;
}

/**
 * The one action menu a group row shows, on the desktop table and the stacked
 * list. The kit fixes the item order and the icons; this component fixes which
 * of them a row offers, so the two surfaces cannot drift.
 *
 * `manageVia` is the API's per-row answer, not the caller's `/me/permissions`
 * scope: a Teacher holds `group.manage` on the classes they created, and an
 * org-wide checker would hide the menu on them (ADR-0015 §4.3).
 */
export function GroupRowMenu({
  group,
  t,
  touch = false,
  onOpen,
  onEdit,
  onDelete,
  onReport,
}: GroupRowMenuProps) {
  const canManage = group.manageVia === 'group.manage';
  // A group someone else made stays readable and reportable. The lock states why
  // the edit and delete items are absent, as the icon row stated it before.
  const locked = group.manageVia === null;
  return (
    <div className="flex items-center justify-end gap-1">
      {locked && (
        <span
          title={t('not_owned')}
          className={cn(
            'inline-flex items-center justify-center text-muted-foreground/50',
            touch ? 'size-11' : 'h-9 w-9',
          )}
        >
          <Lock className="w-4 h-4" aria-hidden="true" />
        </span>
      )}
      <ActionMenu
        t={t}
        srLabel={{ k: 'more_actions_for', values: { name: group.name } }}
        className={touch ? 'size-11' : undefined}
        touch={touch}
        open={{ mode: 'view', label: t('open_group'), onSelect: onOpen }}
        edit={canManage ? { label: t('edit'), onSelect: onEdit } : undefined}
        secondary={
          onReport ? (
            <ActionMenuItem icon={Flag} touch={touch} onSelect={onReport}>
              {t('report')}
            </ActionMenuItem>
          ) : undefined
        }
        deleteAction={canManage ? { label: t('delete'), onSelect: onDelete } : undefined}
      />
    </div>
  );
}
