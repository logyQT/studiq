'use client';

import { Button, Skeleton } from '@studiq/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { GroupDetailHeader } from '@/components/groups/group-detail-header';
import { GroupMembersSection } from '@/components/groups/group-members-section';
import { GroupRolesSection } from '@/components/groups/group-roles-section';
import { EntityNotFound } from '@/components/shared/entity-not-found';
import { ErrorState } from '@/components/shared/empty-state';
import { useApiQuery } from '@/hooks/use-api';
import { useBreadcrumbLabel } from '@/hooks/use-breadcrumbs';
import { useOrgs } from '@/hooks/use-orgs';
import { ApiError, apiPut } from '@/lib/api';
import {
  type AddableProbe,
  buildRosterPayload,
  GROUP_AREA_BASE,
  type GroupArea,
  type GroupMember,
  type GroupSummary,
  resolveGroupAccess,
  resolveGroupView,
  type RosterEdit,
  rosterLabel,
} from '@/lib/group-detail';
import { canLoadOrgScoped } from '@/lib/org-scoped-load';
import { groupKeys, organizationKeys } from '@/lib/query-keys';
import { type AddableOrgMember, toGroupMemberOptions } from '@/lib/group-role';

const GROUPS_URL = '/api/v1/organization/groups';

/** The member list as `GET /organization/members` returns it for label lookup. */
interface OrgMemberRow {
  id: string;
  email: string;
  full_name: string | null;
}

export function GroupDetailScreen({ area }: { area: GroupArea }) {
  const t = useTranslations('ManageGroupsPage');
  const { groupId } = useParams<{ groupId: string }>();
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const activeOrgId = activeOrg?.id;
  const enabled = canLoadOrgScoped(activeOrgId);
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);

  const groupsQuery = useApiQuery<GroupSummary[]>({
    queryKey: groupKeys.list(activeOrgId),
    url: GROUPS_URL,
    enabled,
  });

  const view = resolveGroupView({
    isLoading: orgsPending || (enabled && groupsQuery.isPending),
    isError: groupsQuery.isError,
    rows: groupsQuery.data,
    id: groupId,
  });
  const group = view.kind === 'ready' ? view.group : null;
  useBreadcrumbLabel(groupId, group?.name);

  const ready = group !== null;
  const membersQuery = useApiQuery<GroupMember[]>({
    queryKey: groupKeys.members(groupId),
    url: `${GROUPS_URL}/${groupId}/members`,
    enabled: enabled && ready,
  });
  const orgMembersQuery = useApiQuery<OrgMemberRow[]>({
    queryKey: organizationKeys.members(activeOrgId),
    url: '/api/v1/organization/members',
    enabled: enabled && ready,
  });
  const addableQuery = useApiQuery<AddableOrgMember[]>({
    queryKey: ['groups', groupId, 'addable-members'],
    url: `${GROUPS_URL}/${groupId}/addable-members`,
    enabled: enabled && ready && group.manageVia !== null,
    retry: 0,
  });

  const addableForbidden =
    addableQuery.error instanceof ApiError && addableQuery.error.status === 403;
  const addableProbe: AddableProbe =
    group?.manageVia === null
      ? 'forbidden'
      : addableForbidden
        ? 'forbidden'
        : addableQuery.isSuccess
          ? 'granted'
          : 'pending';
  const access = resolveGroupAccess(group?.manageVia ?? null, addableProbe);

  const labels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const member of orgMembersQuery.data ?? []) {
      map[member.id] = rosterLabel(member.full_name, member.email);
    }
    for (const member of addableQuery.data ?? []) {
      map[member.id] = rosterLabel(member.fullName, member.email);
    }
    return map;
  }, [orgMembersQuery.data, addableQuery.data]);

  const confirmed = membersQuery.data ?? [];
  const hasLabels = Object.keys(labels).length > 0;
  const rosterOptions = useMemo(
    () => toGroupMemberOptions(addableQuery.data ?? []),
    [addableQuery.data],
  );

  async function saveRoster(edit: RosterEdit): Promise<boolean> {
    setSaving(true);
    try {
      await apiPut<unknown>(
        `${GROUPS_URL}/${groupId}/members`,
        buildRosterPayload(confirmed, edit, rosterOptions),
      );
      toast.success(t('members_updated'));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: groupKeys.members(groupId) }),
        queryClient.invalidateQueries({ queryKey: groupKeys.list(activeOrgId) }),
      ]);
      return true;
    } catch {
      toast.error(t('members_update_failed'));
      return false;
    } finally {
      setSaving(false);
    }
  }

  if (view.kind === 'loading') {
    return (
      <div className="space-y-6">
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (view.kind === 'error') {
    return (
      <div className="space-y-4">
        <ErrorState onRetry={() => void groupsQuery.refetch()} />
        <div className="text-center">
          <Button asChild variant="link">
            <Link href={GROUP_AREA_BASE[area]}>{t('back_to_groups')}</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (view.kind === 'not-found') {
    return (
      <EntityNotFound
        titleKey="group_not_found"
        descriptionKey="group_not_found_desc"
        fallback={{ href: GROUP_AREA_BASE[area], label: t('back_to_groups') }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <GroupDetailHeader
        group={view.group}
        canEdit={access.canEditGroup}
        orgId={activeOrgId}
        basePath={GROUP_AREA_BASE[area]}
        t={t}
      />
      <GroupMembersSection
        key={`members-${view.group.id}`}
        group={view.group}
        confirmed={confirmed}
        labels={labels}
        hasLabels={hasLabels}
        addable={addableQuery.data ?? []}
        canWrite={access.canWriteRoster}
        loading={membersQuery.isPending && !membersQuery.isError}
        error={membersQuery.isError}
        addableLoading={addableQuery.isPending}
        addableError={addableQuery.isError && !addableForbidden}
        saving={saving}
        onRetry={() => void membersQuery.refetch()}
        onRetryAddable={() => void addableQuery.refetch()}
        onSave={saveRoster}
        t={t}
      />
      <GroupRolesSection
        key={`roles-${view.group.id}`}
        confirmed={confirmed}
        labels={labels}
        hasLabels={hasLabels}
        canWrite={access.canWriteRoster}
        loading={membersQuery.isPending && !membersQuery.isError}
        error={membersQuery.isError}
        saving={saving}
        onRetry={() => void membersQuery.refetch()}
        onSave={saveRoster}
        t={t}
      />
    </div>
  );
}
