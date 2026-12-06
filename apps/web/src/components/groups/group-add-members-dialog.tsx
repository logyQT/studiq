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
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  Input,
  Label,
} from '@studiq/ui';
import type { useTranslations } from 'next-intl';
import type { RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMediaQuery } from '@/hooks/use-media-query';
import { personLabel, returnFocusToPicker } from '@/lib/group-detail';
import type { AddableOrgMember } from '@/lib/group-role';
import {
  MEMBER_PICKER_DESKTOP_QUERY,
  resolveMemberPickerSurface,
  type MemberPickerSurface,
} from '@/lib/member-picker-surface';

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
  /** Where focus returns on close: the button that opened the picker. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Focused instead when that button unmounted while the picker was open. */
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  t: Translator;
}

/**
 * Bulk add from the organization's own members. A checkbox list instead of a
 * chip row: a long e-mail wraps onto its own line instead of widening the
 * control, and selecting several people is one action.
 *
 * Below `lg` the same body is a bottom drawer: 95 dvh with the list as the only
 * scrolling region, so the search field and the confirm action stay put while
 * the on-screen keyboard is open.
 */
export function GroupAddMembersDialog({
  open,
  onOpenChange,
  members,
  takenIds,
  onAdd,
  returnFocusRef,
  fallbackFocusRef,
  t,
}: GroupAddMembersDialogProps) {
  const surface = resolveMemberPickerSurface(useMediaQuery(MEMBER_PICKER_DESKTOP_QUERY));
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);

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

  function content(variant: MemberPickerSurface) {
    const actions = (
      <>
        <Button
          type="button"
          variant="outline"
          className="h-11 lg:h-9"
          onClick={() => onOpenChange(false)}
        >
          {t('cancel')}
        </Button>
        <Button
          type="button"
          className="h-11 lg:h-9"
          disabled={selected.size === 0}
          onClick={confirm}
        >
          {t('add_selected', { count: selected.size })}
        </Button>
      </>
    );

    return (
      <>
        <div className="space-y-2">
          <Label htmlFor="add-members-search">{t('add_members_search')}</Label>
          <Input
            id="add-members-search"
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>

        <ul
          className={
            variant === 'drawer'
              ? 'min-h-0 flex-1 space-y-2 overflow-y-auto pr-1'
              : 'max-h-[50vh] space-y-2 overflow-y-auto pr-1'
          }
        >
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

        {variant === 'dialog' ? (
          <DialogFooter>{actions}</DialogFooter>
        ) : (
          <div className="flex shrink-0 flex-col gap-2">{actions}</div>
        )}
      </>
    );
  }

  if (surface === 'dialog') {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
          onCloseAutoFocus={(event) =>
            returnFocusToPicker(
              event,
              returnFocusRef?.current ?? null,
              fallbackFocusRef?.current ?? null,
            )
          }
        >
          <DialogHeader>
            <DialogTitle>{t('add_members_title')}</DialogTitle>
            <DialogDescription>{t('add_members_desc')}</DialogDescription>
          </DialogHeader>
          {content('dialog')}
        </DialogContent>
      </Dialog>
    );
  }

  // Vaul prevents Radix's mount focus by default, so the trigger would keep it
  // and the focus scope would have nothing to trap. Focus the search field: it
  // is the first control, after the drag handle.
  return (
    <Drawer open={open} onOpenChange={onOpenChange} direction="bottom">
      <DrawerContent
        className="flex flex-col overflow-clip"
        style={{ height: '95dvh', maxHeight: '95dvh' }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
        onCloseAutoFocus={(event) =>
          returnFocusToPicker(
            event,
            returnFocusRef?.current ?? null,
            fallbackFocusRef?.current ?? null,
          )
        }
      >
        <DrawerHeader>
          <DrawerTitle>{t('add_members_title')}</DrawerTitle>
          <DrawerDescription>{t('add_members_desc')}</DrawerDescription>
        </DrawerHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-4">{content('drawer')}</div>
      </DrawerContent>
    </Drawer>
  );
}
