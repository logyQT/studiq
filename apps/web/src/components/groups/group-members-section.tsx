'use client';

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@studiq/ui';
import { Plus, Trash2, Undo2, Users } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useMemo, useRef, useState } from 'react';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { GroupAddMembersDialog } from '@/components/groups/group-add-members-dialog';
import { SrLabel } from '@/components/shared/sr-label';
import {
  buildRosterRows,
  type GroupMember,
  isRosterEscape,
  personLabel,
  type RosterEdit,
  type RosterPerson,
  rosterChanged,
  rosterTakenIds,
} from '@/lib/group-detail';
import type { AddableOrgMember, GroupMemberRole } from '@/lib/group-role';

type Translator = ReturnType<typeof useTranslations>;

const EMPTY_DRAFT: RosterEdit = { add: [], remove: [], roles: {} };

interface GroupMembersSectionProps {
  confirmed: GroupMember[];
  people: Readonly<Record<string, RosterPerson>>;
  /** False when no label source returned rows: the roster shows the note. */
  hasPeople: boolean;
  addable: AddableOrgMember[];
  canWrite: boolean;
  /** The caller. Their saved row is read-only: the server refuses to change it (#1773). */
  selfId: string | undefined;
  loading: boolean;
  error: boolean;
  addableLoading: boolean;
  addableError: boolean;
  saving: boolean;
  onRetry: () => void;
  onRetryAddable: () => void;
  onSave: (edit: RosterEdit) => Promise<boolean>;
  t: Translator;
}

/** One roster row: the person, their inline group role and the remove action. */
function RosterRow({
  person,
  fallback,
  role,
  removed,
  canWrite,
  locked,
  onRoleChange,
  onRemove,
  onUndo,
  t,
}: {
  person: RosterPerson | undefined;
  fallback: string;
  role: GroupMemberRole;
  removed: boolean;
  canWrite: boolean;
  /** The caller's own saved row. */
  locked: boolean;
  onRoleChange: (role: GroupMemberRole) => void;
  onRemove: () => void;
  onUndo: () => void;
  t: Translator;
}) {
  const label = personLabel(person, fallback);
  const editable = canWrite && !locked;
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="wrap-anywhere text-sm font-medium" title={label}>
          {person?.name ?? person?.email ?? fallback}
          {locked && <span className="font-normal text-muted-foreground"> {t('self_label')}</span>}
        </p>
        {person?.name && (
          <p className="wrap-anywhere text-xs text-muted-foreground" title={person.email}>
            {person.email}
          </p>
        )}
        {canWrite && locked && <p className="text-xs text-muted-foreground">{t('self_locked')}</p>}
        {removed && <Badge variant="outline">{t('marked_for_removal')}</Badge>}
      </div>
      <div className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0">
        {removed ? null : editable ? (
          <Select
            value={role}
            onValueChange={(value) => {
              if (value === 'teacher' || value === 'member') onRoleChange(value);
            }}
          >
            <SelectTrigger
              className="min-w-0 flex-1 sm:w-40 sm:flex-none"
              aria-label={`${label}: ${t('member_roles_label')}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="teacher">{t('role_teacher')}</SelectItem>
              <SelectItem value="member">{t('role_member')}</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <span className="text-sm text-muted-foreground">
            {role === 'teacher' ? t('role_teacher') : t('role_member')}
          </span>
        )}
        {editable &&
          (removed ? (
            <Button type="button" variant="ghost" size="sm" onClick={onUndo}>
              <Undo2 className="mr-1 h-4 w-4" aria-hidden="true" />
              {t('undo')}
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="icon" onClick={onRemove}>
              <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
              <SrLabel k="remove_member" values={{ name: label }} />
            </Button>
          ))}
      </div>
    </li>
  );
}

export function GroupMembersSection({
  confirmed,
  people,
  hasPeople,
  addable,
  canWrite,
  selfId,
  loading,
  error,
  addableLoading,
  addableError,
  saving,
  onRetry,
  onRetryAddable,
  onSave,
  t,
}: GroupMembersSectionProps) {
  const [draft, setDraft] = useState<RosterEdit>(EMPTY_DRAFT);
  const [adding, setAdding] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);

  const takenIds = useMemo(() => rosterTakenIds(confirmed, draft), [confirmed, draft]);
  const rows = buildRosterRows(confirmed, draft, addable.map(toOption));
  const dirty = rosterChanged(confirmed, draft);

  function setRole(userId: string, role: GroupMemberRole) {
    setDraft((current) => {
      const roles = { ...current.roles };
      const saved = confirmed.find((member) => member.userId === userId)?.role;
      if (saved === role) delete roles[userId];
      else roles[userId] = role;
      return { ...current, roles };
    });
  }

  function remove(userId: string, added: boolean) {
    setDraft((current) =>
      added
        ? { ...current, add: current.add.filter((id) => id !== userId) }
        : { ...current, remove: [...current.remove, userId] },
    );
  }

  function undo(userId: string) {
    setDraft((current) => ({
      ...current,
      remove: current.remove.filter((id) => id !== userId),
    }));
  }

  function add(userIds: string[]) {
    setDraft((current) => ({
      ...current,
      add: [...current.add, ...userIds.filter((id) => !current.add.includes(id))],
    }));
  }

  async function handleSave() {
    const saved = await onSave(draft);
    if (saved) discardDraft();
  }

  /** Cancel and Save both disable themselves, so focus moves off them. */
  function discardDraft() {
    setDraft(EMPTY_DRAFT);
    headingRef.current?.focus();
  }

  function cancelOnEscape(event: React.KeyboardEvent<HTMLElement>) {
    if (!isRosterEscape(event, dirty)) return;
    event.preventDefault();
    discardDraft();
  }

  const addButton = canWrite ? (
    <Button
      ref={addButtonRef}
      type="button"
      variant="outline"
      size="sm"
      onClick={() => setAdding(true)}
      disabled={addableLoading || addableError}
    >
      <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
      {t('add_members')}
    </Button>
  ) : null;
  // An empty group shows the add action inside the empty state, so the header
  // does not repeat the same control with the same name.
  const rosterEmpty = rows.length === 0;

  return (
    <Card onKeyDown={cancelOnEscape}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="flex items-center gap-2 leading-none font-semibold"
        >
          <Users className="h-5 w-5" aria-hidden="true" />
          {t('members_label')}
        </h2>
        {rosterEmpty ? null : addButton}
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <ErrorState compact onRetry={onRetry} />
        ) : loading ? (
          <p className="py-4 text-sm text-muted-foreground">{t('common_loading')}</p>
        ) : rosterEmpty ? (
          canWrite ? (
            <EmptyState
              compact
              icon={Users}
              title={t('members_empty_title')}
              description={t('members_empty_desc')}
              action={addButton}
            />
          ) : (
            <p className="py-4 text-sm text-muted-foreground">{t('members_readonly_empty')}</p>
          )
        ) : !hasPeople ? (
          <p className="text-sm text-muted-foreground">{t('names_hidden')}</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => (
              <RosterRow
                key={row.userId}
                person={people[row.userId]}
                fallback={t('former_member')}
                role={row.role}
                removed={row.removed}
                canWrite={canWrite}
                locked={row.userId === selfId && !row.added}
                onRoleChange={(role) => setRole(row.userId, role)}
                onRemove={() => remove(row.userId, row.added)}
                onUndo={() => undo(row.userId)}
                t={t}
              />
            ))}
          </ul>
        )}

        {addableError && (
          <div className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{t('members_addable_failed')}</span>
            <Button type="button" variant="outline" size="sm" onClick={onRetryAddable}>
              {t('retry')}
            </Button>
          </div>
        )}

        {canWrite && !error && !loading && !rosterEmpty && hasPeople && (
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={!dirty || saving}
              onClick={discardDraft}
            >
              {t('cancel')}
            </Button>
            <Button type="button" disabled={!dirty || saving} onClick={() => void handleSave()}>
              {saving ? t('saving') : t('save')}
            </Button>
          </div>
        )}
      </CardContent>

      {canWrite && (
        <GroupAddMembersDialog
          open={adding}
          onOpenChange={setAdding}
          members={addable}
          takenIds={takenIds}
          onAdd={add}
          returnFocusRef={addButtonRef}
          fallbackFocusRef={headingRef}
          t={t}
        />
      )}
    </Card>
  );
}

/** `buildRosterRows` needs the org role, not a rendered label. */
function toOption(member: AddableOrgMember) {
  return { value: member.id, orgRoleName: member.orgRoleName };
}
