'use client';

import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@studiq/ui';
import type { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { personLabel } from '@/lib/group-detail';
import type { AddableOrgMember } from '@/lib/group-role';

type Translator = ReturnType<typeof useTranslations>;

interface GroupAddMembersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every org member the roster endpoint offers. */
  members: AddableOrgMember[];
  /** Ids already on the page — the confirmed roster and the unsaved draft. */
  takenIds: ReadonlySet<string>;
  /** Adds every selected person to the draft in one action. */
  onAdd: (userIds: string[]) => void;
  t: Translator;
}

/**
 * Bulk add from the organization's own members. A checkbox list instead of a
 * chip row: a long e-mail wraps onto its own line instead of widening the
 * control, and selecting several people is one action.
 */
export function GroupAddMembersDialog({
  open,
  onOpenChange,
  members,
  takenIds,
  onAdd,
  t,
}: GroupAddMembersDialogProps) {
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setSelected(new Set());
  }, [open]);

  const available = useMemo(
    () => members.filter((member) => !takenIds.has(member.id)),
    [members, takenIds],
  );
  const needle = search.trim().toLocaleLowerCase();
  const visible = useMemo(
    () =>
      needle === ''
        ? available
        : available.filter(
            (member) =>
              (member.fullName?.toLocaleLowerCase().includes(needle) ?? false) ||
              member.email.toLocaleLowerCase().includes(needle),
          ),
    [available, needle],
  );

  function toggle(userId: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(userId);
      else next.delete(userId);
      return next;
    });
  }

  function confirm() {
    if (selected.size === 0) return;
    onAdd([...selected]);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('add_members_title')}</DialogTitle>
          <DialogDescription>{t('add_members_desc')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="add-members-search">{t('add_members_search')}</Label>
          <Input
            id="add-members-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <ul className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
          {visible.map((member) => {
            const checked = selected.has(member.id);
            return (
              <li key={member.id}>
                <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md border p-3">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(value) => toggle(member.id, value === true)}
                    aria-label={personLabel(
                      { name: member.fullName, email: member.email },
                      member.email,
                    )}
                    className="mt-0.5 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="wrap-anywhere block text-sm font-medium">
                      {member.fullName ?? member.email}
                    </span>
                    {member.fullName && (
                      <span className="wrap-anywhere block text-xs text-muted-foreground">
                        {member.email}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
          {visible.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">
              {available.length === 0 ? t('add_members_none') : t('members_empty')}
            </li>
          )}
        </ul>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button type="button" disabled={selected.size === 0} onClick={confirm}>
            {t('add_selected', { count: selected.size })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
