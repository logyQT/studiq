'use client';

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from '@studiq/ui';
import { Check, Plus } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import type { AddableOrgMember } from '@/lib/group-role';
import { rosterLabel } from '@/lib/group-detail';

type Translator = ReturnType<typeof useTranslations>;

interface GroupAddMembersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Every org member the roster endpoint offers. */
  members: AddableOrgMember[];
  /** Ids already in the confirmed roster; they are not offered again. */
  memberIds: ReadonlySet<string>;
  /** Ids added to the draft in this session; they render as Added. */
  addedIds: readonly string[];
  onAdd: (userId: string) => void;
  t: Translator;
}

/**
 * The add list is a dialog, not a multi-select: long e-mails wrap onto their own
 * line instead of widening a chip row (the defect this page replaces).
 */
export function GroupAddMembersDialog({
  open,
  onOpenChange,
  members,
  memberIds,
  addedIds,
  onAdd,
  t,
}: GroupAddMembersDialogProps) {
  const [search, setSearch] = useState('');

  useEffect(() => {
    if (open) setSearch('');
  }, [open]);

  const available = useMemo(
    () => members.filter((member) => !memberIds.has(member.id)),
    [members, memberIds],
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
  const added = new Set(addedIds);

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
            placeholder={t('members_placeholder')}
          />
        </div>

        <ul className="max-h-[50vh] space-y-2 overflow-y-auto pr-1" aria-live="polite">
          {visible.map((member) => {
            const isAdded = added.has(member.id);
            const label = rosterLabel(member.fullName, member.email);
            return (
              <li
                key={member.id}
                className="flex min-w-0 items-start justify-between gap-3 rounded-md border p-3"
              >
                <div className="min-w-0 space-y-1">
                  {member.fullName && (
                    <p className="wrap-anywhere text-sm font-medium" title={member.fullName}>
                      {member.fullName}
                    </p>
                  )}
                  <p className="wrap-anywhere text-xs text-muted-foreground" title={member.email}>
                    {member.email}
                  </p>
                </div>
                <Button
                  type="button"
                  variant={isAdded ? 'outline' : 'secondary'}
                  size="sm"
                  className="shrink-0"
                  disabled={isAdded}
                  onClick={() => onAdd(member.id)}
                  aria-label={`${t('add_members_add')}: ${label}`}
                >
                  {isAdded ? (
                    <Check className="mr-1 h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
                  )}
                  {isAdded ? t('add_members_added') : t('add_members_add')}
                </Button>
              </li>
            );
          })}
          {visible.length === 0 && (
            <li className="py-6 text-center text-sm text-muted-foreground">{t('members_empty')}</li>
          )}
        </ul>

        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('add_members_done')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
