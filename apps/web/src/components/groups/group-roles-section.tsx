'use client';

import {
  Card,
  CardContent,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@studiq/ui';
import { ShieldCheck } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import { useState } from 'react';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { GroupSectionFooter, GroupSectionHeader } from '@/components/groups/group-section';
import { type GroupMember, memberLabel, type RosterEdit } from '@/lib/group-detail';
import type { GroupMemberRole } from '@/lib/group-role';

type Translator = ReturnType<typeof useTranslations>;

interface GroupRolesSectionProps {
  confirmed: GroupMember[];
  labels: Readonly<Record<string, string>>;
  hasLabels: boolean;
  canWrite: boolean;
  loading: boolean;
  error: boolean;
  saving: boolean;
  onRetry: () => void;
  onSave: (edit: RosterEdit) => Promise<boolean>;
  t: Translator;
}

/**
 * A stacked list, not a table: at 390 px the label and the Select stack, so the
 * role control is never clipped (the reported defect).
 */
export function GroupRolesSection({
  confirmed,
  labels,
  hasLabels,
  canWrite,
  loading,
  error,
  saving,
  onRetry,
  onSave,
  t,
}: GroupRolesSectionProps) {
  const [draft, setDraft] = useState<Record<string, GroupMemberRole>>({});

  const roleOf = (member: GroupMember): GroupMemberRole => draft[member.userId] ?? member.role;
  const dirty = confirmed.some((member) => roleOf(member) !== member.role);

  async function handleSave() {
    const saved = await onSave({ add: [], remove: [], roles: draft });
    if (saved) setDraft({});
  }

  return (
    <Card>
      <GroupSectionHeader icon={ShieldCheck} title={t('member_roles_label')} />
      <CardContent className="space-y-4">
        {error ? (
          <ErrorState compact onRetry={onRetry} />
        ) : loading ? (
          <p className="py-4 text-sm text-muted-foreground">{t('common_loading')}</p>
        ) : confirmed.length === 0 ? (
          <EmptyState compact icon={ShieldCheck} title={t('roles_empty')} />
        ) : !hasLabels ? (
          <p className="text-sm text-muted-foreground">{t('names_hidden')}</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">{t('roles_hint')}</p>
            <ul className="space-y-3">
              {confirmed.map((member) => {
                const label = memberLabel(member.userId, labels, t('former_member'));
                const role = roleOf(member);
                return (
                  <li
                    key={member.userId}
                    className="flex min-w-0 flex-col gap-2 border-b pb-3 last:border-b-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <span className="min-w-0 wrap-anywhere text-sm" title={label}>
                      {label}
                    </span>
                    {canWrite ? (
                      <Select
                        value={role}
                        onValueChange={(value) => {
                          if (value !== 'teacher' && value !== 'member') return;
                          setDraft((current) => ({ ...current, [member.userId]: value }));
                        }}
                      >
                        <SelectTrigger
                          className="w-full sm:w-40"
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
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {canWrite && !error && confirmed.length > 0 && hasLabels && (
          <GroupSectionFooter
            dirty={dirty}
            saving={saving}
            onCancel={() => setDraft({})}
            onSave={() => void handleSave()}
            t={t}
          />
        )}
      </CardContent>
    </Card>
  );
}
