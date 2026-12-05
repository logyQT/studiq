'use client';

import { Badge, Button, Card, CardContent } from '@studiq/ui';
import { Plus, Trash2, Undo2, Users } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { GroupAddMembersDialog } from '@/components/groups/group-add-members-dialog';
import {
  GroupCounts,
  GroupSectionFooter,
  GroupSectionHeader,
} from '@/components/groups/group-section';
import { SrLabel } from '@/components/shared/sr-label';
import {
  type GroupMember,
  type GroupSummary,
  memberLabel,
  type RosterEdit,
  rosterLabel,
} from '@/lib/group-detail';
import type { AddableOrgMember } from '@/lib/group-role';

type Translator = ReturnType<typeof useTranslations>;

interface MembersDraft {
  add: string[];
  remove: string[];
}

const EMPTY_DRAFT: MembersDraft = { add: [], remove: [] };

interface GroupMembersSectionProps {
  group: GroupSummary;
  confirmed: GroupMember[];
  labels: Readonly<Record<string, string>>;
  /** False when no label source returned rows: show the counts and the note. */
  hasLabels: boolean;
  addable: AddableOrgMember[];
  canWrite: boolean;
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

/** One row: a long name or e-mail wraps inside the card instead of widening it. */
function MemberRow({
  label,
  title,
  badge,
  action,
}: {
  label: string;
  title: string;
  badge?: string;
  action?: React.ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-start justify-between gap-3 rounded-md border p-3">
      <div className="min-w-0 space-y-1">
        <p className="wrap-anywhere text-sm font-medium" title={title}>
          {label}
        </p>
        {badge && <Badge variant="outline">{badge}</Badge>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </li>
  );
}

export function GroupMembersSection({
  group,
  confirmed,
  labels,
  hasLabels,
  addable,
  canWrite,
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
  const [draft, setDraft] = useState<MembersDraft>(EMPTY_DRAFT);
  const [adding, setAdding] = useState(false);

  const memberIds = useMemo(() => new Set(confirmed.map((member) => member.userId)), [confirmed]);
  const removed = new Set(draft.remove);
  const dirty = draft.add.length > 0 || draft.remove.length > 0;

  const addedRows = draft.add.map((userId) => {
    const option = addable.find((member) => member.id === userId);
    return {
      userId,
      label: memberLabel(
        userId,
        labels,
        option ? rosterLabel(option.fullName, option.email) : t('former_member'),
      ),
    };
  });

  async function handleSave() {
    const saved = await onSave({ add: draft.add, remove: draft.remove, roles: {} });
    if (saved) setDraft(EMPTY_DRAFT);
  }

  const addButton = canWrite ? (
    <Button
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
  const rosterEmpty = confirmed.length === 0 && draft.add.length === 0;

  return (
    <Card>
      <GroupSectionHeader
        icon={Users}
        title={t('members_label')}
        action={rosterEmpty ? undefined : addButton}
      />
      <CardContent className="space-y-4">
        {error ? (
          <ErrorState compact onRetry={onRetry} />
        ) : loading ? (
          <p className="py-4 text-sm text-muted-foreground">{t('common_loading')}</p>
        ) : !hasLabels && confirmed.length > 0 ? (
          <div className="space-y-3">
            <GroupCounts memberCount={group.memberCount} teacherCount={group.teacherCount} t={t} />
            <p className="text-sm text-muted-foreground">{t('names_hidden')}</p>
          </div>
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
        ) : (
          <ul className="space-y-2">
            {confirmed.map((member) => {
              const isRemoved = removed.has(member.userId);
              const label = memberLabel(member.userId, labels, t('former_member'));
              return (
                <MemberRow
                  key={member.userId}
                  label={label}
                  title={label}
                  badge={isRemoved ? t('marked_for_removal') : undefined}
                  action={
                    canWrite ? (
                      isRemoved ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setDraft((current) => ({
                              ...current,
                              remove: current.remove.filter((id) => id !== member.userId),
                            }))
                          }
                        >
                          <Undo2 className="mr-1 h-4 w-4" aria-hidden="true" />
                          {t('undo')}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() =>
                            setDraft((current) => ({
                              ...current,
                              remove: [...current.remove, member.userId],
                            }))
                          }
                        >
                          <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                          <SrLabel k="remove_member" values={{ name: label }} />
                        </Button>
                      )
                    ) : undefined
                  }
                />
              );
            })}
            {addedRows.map((row) => (
              <MemberRow
                key={row.userId}
                label={row.label}
                title={row.label}
                badge={t('add_members_added')}
                action={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() =>
                      setDraft((current) => ({
                        ...current,
                        add: current.add.filter((id) => id !== row.userId),
                      }))
                    }
                  >
                    <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                    <SrLabel k="remove_member" values={{ name: row.label }} />
                  </Button>
                }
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

        {canWrite && !error && (
          <GroupSectionFooter
            dirty={dirty}
            saving={saving}
            onCancel={() => setDraft(EMPTY_DRAFT)}
            onSave={() => void handleSave()}
            t={t}
          />
        )}
      </CardContent>

      {canWrite && (
        <GroupAddMembersDialog
          open={adding}
          onOpenChange={setAdding}
          members={addable}
          memberIds={memberIds}
          addedIds={draft.add}
          onAdd={(userId) =>
            setDraft((current) =>
              current.add.includes(userId)
                ? current
                : { ...current, add: [...current.add, userId] },
            )
          }
          t={t}
        />
      )}
    </Card>
  );
}
