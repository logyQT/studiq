'use client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  UserAvatar,
} from '@studiq/ui';
import { Search, Shield, UserMinus, Users } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { MembersFrameSkeleton, MembersRowsSkeleton } from '@/components/manage/members-skeleton';
import { useContentGate } from '@/hooks/use-content-gate';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { useOrgs } from '@/hooks/use-orgs';
import { usePermission } from '@/hooks/use-permission';
import { apiDelete, apiGet, apiPut } from '@/lib/api';
import { formatDate } from '@/lib/datetime';
import { resolveMemberActions } from '@/lib/member-actions';
import { loadMembersDirectory } from '@/lib/members-directory';
import { SrLabel } from '@/components/shared/sr-label';
import { MemberExportButton } from '@/components/manage/member-export-button';
import { EmptyState, ErrorState, NoResultsState } from '@/components/shared/empty-state';
import { resolveListEmptyView } from '@/lib/list-empty-view';

interface GroupInfo {
  id: string;
  name: string;
  role: string;
}

interface Member {
  id: string;
  email: string;
  full_name: string | null;
  orgRoleName: string;
  orgRoleId: string;
  created_at: string;
  groups: GroupInfo[];
}

interface OrgGroup {
  id: string;
  name: string;
  description: string | null;
}

interface OrgRole {
  id: string;
  name: string;
  displayName?: string;
}

/** One entry of `PUT /organization/groups/:id/members`. */
interface GroupMember {
  userId: string;
  role: string;
}

/** A group the member is not assigned to yet; the same defaults `openManageDialog` writes. */
const UNASSIGNED_GROUP = { checked: false, role: 'member' } as const;

export default function MembersPage() {
  const { activeOrg } = useOrgs();
  const t = useTranslations('ManageMembersPage');
  const locale = useLocale();
  const { user } = useAuth();
  const permission = usePermission();
  const [members, setMembers] = useState<Member[]>([]);
  const [orgGroups, setOrgGroups] = useState<OrgGroup[]>([]);
  const [roles, setRoles] = useState<OrgRole[]>([]);
  const [groupsReadable, setGroupsReadable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [filterRole, setFilterRole] = useState('all');
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [changingRole, setChangingRole] = useState<{ id: string; orgRoleId: string } | null>(null);
  const [managingMember, setManagingMember] = useState<Member | null>(null);
  const [groupAssignments, setGroupAssignments] = useState<
    Record<string, { checked: boolean; role: string }>
  >({});

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const directory = await loadMembersDirectory<Member, OrgGroup, OrgRole>(apiGet<unknown>);
      setMembers(directory.members);
      setOrgGroups(directory.groups);
      setRoles(directory.roles);
      setGroupsReadable(directory.groupsReadable);
    } catch {
      // A failed read is an error with a retry, never the previous org's roster
      // and never "no members".
      setMembers([]);
      setOrgGroups([]);
      setRoles([]);
      setGroupsReadable(false);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useOrgScopedLoad(load);

  const filtered = members.filter((m) => {
    const matchesSearch =
      m.email.toLowerCase().includes(search.toLowerCase()) ||
      (m.full_name?.toLowerCase().includes(search.toLowerCase()) ?? false);
    const matchesRole = filterRole === 'all' || m.orgRoleName === filterRole;
    return matchesSearch && matchesRole;
  });
  const exportParams = new URLSearchParams();
  if (search) exportParams.set('q', search);
  if (filterRole !== 'all') exportParams.set('role', filterRole);

  const emptyView = resolveListEmptyView({
    visibleCount: filtered.length,
    query: search,
    activeFilters: filterRole !== 'all' ? 1 : 0,
  });

  const memberActions = resolveMemberActions({
    canManageMembers: permission('org.member.manage'),
    canManageGroupMembers: permission('group.member.manage'),
    groupsReadable,
  });

  function openManageDialog(member: Member) {
    setManagingMember(member);
    const assignments: Record<string, { checked: boolean; role: string }> = {};
    for (const group of orgGroups) {
      const membership = member.groups.find((g) => g.id === group.id);
      assignments[group.id] = {
        checked: !!membership,
        role: membership?.role ?? 'member',
      };
    }
    setGroupAssignments(assignments);
  }

  async function handleSaveGroupMemberships() {
    if (!managingMember) return;

    const prevGroups = managingMember.groups;
    const changedGroups: { groupId: string; add: boolean; role: string }[] = [];

    for (const group of orgGroups) {
      const assignment = groupAssignments[group.id];
      const wasMember = prevGroups.some((g) => g.id === group.id);
      const isMember = assignment?.checked ?? false;
      const newRole = assignment?.role ?? 'member';

      if (
        isMember !== wasMember ||
        (isMember && newRole !== prevGroups.find((g) => g.id === group.id)?.role)
      ) {
        changedGroups.push({ groupId: group.id, add: isMember, role: newRole });
      }
    }

    if (changedGroups.length === 0) {
      setManagingMember(null);
      return;
    }

    try {
      for (const change of changedGroups) {
        let currentMembers: GroupMember[] =
          (await apiGet<GroupMember[] | undefined>(
            `/api/v1/organization/groups/${change.groupId}/members`,
          )) ?? [];

        if (change.add) {
          const existing = currentMembers.find((cm) => cm.userId === managingMember.id);
          if (existing) {
            existing.role = change.role;
          } else {
            currentMembers.push({ userId: managingMember.id, role: change.role });
          }
        } else {
          currentMembers = currentMembers.filter((cm) => cm.userId !== managingMember.id);
        }

        await apiPut(`/api/v1/organization/groups/${change.groupId}/members`, {
          members: currentMembers,
        });
      }

      toast.success(t('group_membership_updated'));
      setManagingMember(null);
      void load();
    } catch {
      toast.error(t('group_membership_failed'));
    }
  }

  async function handleRemove() {
    if (!removeId) return;
    try {
      await apiDelete(`/api/v1/organization/members?userId=${removeId}`);
      setMembers(members.map((m) => (m.id === removeId ? { ...m, orgRoleName: 'member' } : m)));
      toast.success(t('member_removed'));
    } catch {
      toast.error(t('member_remove_failed'));
    }
    setRemoveId(null);
  }

  async function handleChangeRole() {
    if (!changingRole) return;
    const { id, orgRoleId } = changingRole;
    try {
      await apiPut('/api/v1/organization/members', {
        targetUserId: id,
        newOrgRoleId: orgRoleId,
      });
      const newRoleName = roles.find((r) => r.id === orgRoleId)?.name;
      setMembers((prev) =>
        prev.map((m) =>
          m.id === id ? { ...m, orgRoleId, orgRoleName: newRoleName ?? m.orgRoleName } : m,
        ),
      );
      toast.success(t('role_updated'));
    } catch {
      toast.error(t('role_update_failed'));
    } finally {
      setChangingRole(null);
    }
  }

  const pendingRole = roles.find((r) => r.id === changingRole?.orgRoleId);

  // The roster, the group list and the role list arrive together, so the deadline only decides
  // when the chrome appears: the title, search, role filter, export and table header need no
  // roster and render at once, and the body keeps its placeholder rows until the reads land
  // (see `useContentGate`). The org switch re-runs `load`, which keeps the chrome up.
  const ready = useContentGate(loading, activeOrg?.id ?? 'personal');

  if (!ready) return <MembersFrameSkeleton />;

  return (
    <div className="space-y-6" data-slot="members-page">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold">{t('title')}</h2>
        {!loading && (
          <span className="text-sm text-muted-foreground">
            {t('total_count', { count: members.length })}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-48 flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t('search_placeholder')}
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={filterRole} onValueChange={setFilterRole}>
          <SelectTrigger className="w-40" aria-label={t('role_filter')}>
            <SelectValue placeholder={t('role_filter')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('all_roles')}</SelectItem>
            {roles.map((r) => (
              <SelectItem key={r.id} value={r.name}>
                {r.displayName ?? r.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <MemberExportButton params={exportParams} />
      </div>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('col_member')}</TableHead>
              <TableHead>{t('col_role')}</TableHead>
              {groupsReadable && <TableHead>{t('col_groups')}</TableHead>}
              <TableHead>{t('col_joined')}</TableHead>
              <TableHead className="text-right">{t('col_actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading && <MembersRowsSkeleton />}
            {!loading &&
              filtered.map((m) => (
                <TableRow key={m.id}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <UserAvatar name={m.full_name} email={m.email} size={32} />
                      <div>
                        <p className="font-medium">{m.full_name || t('unnamed')}</p>
                        <p className="text-xs text-muted-foreground">{m.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <span data-testid="member-role" className="text-sm text-muted-foreground">
                      {roles.find((r) => r.name === m.orgRoleName)?.displayName ?? m.orgRoleName}
                    </span>
                  </TableCell>
                  {groupsReadable && (
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {m.groups.length > 0 ? (
                          m.groups.map((g) => (
                            <Badge key={g.id} variant="outline" className="text-xs">
                              {g.name}
                            </Badge>
                          ))
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </div>
                    </TableCell>
                  )}
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(m.created_at, locale)}
                  </TableCell>
                  <TableCell className="text-right">
                    {m.id === user?.id ? (
                      <span className="text-xs text-muted-foreground">{t('self_label')}</span>
                    ) : (
                      <div className="flex justify-end gap-2">
                        {memberActions.canManageGroups && (
                          <Button variant="ghost" size="sm" onClick={() => openManageDialog(m)}>
                            {t('manage_groups')}
                          </Button>
                        )}
                        {memberActions.canChangeRole && (
                          <Select
                            value={m.orgRoleId}
                            onValueChange={(orgRoleId) => {
                              if (orgRoleId === m.orgRoleId) return;
                              setChangingRole({ id: m.id, orgRoleId });
                            }}
                          >
                            <SelectTrigger className="w-36 h-8">
                              <Shield className="mr-1 h-3 w-3" />
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {roles.map((r) => (
                                <SelectItem key={r.id} value={r.id}>
                                  {r.displayName ?? r.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                        {memberActions.canRemove && (
                          <Button variant="ghost" size="icon" onClick={() => setRemoveId(m.id)}>
                            <UserMinus className="h-4 w-4 text-destructive" />
                            <SrLabel k="remove_member" values={{ name: m.full_name || m.email }} />
                          </Button>
                        )}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            {!loading && filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={groupsReadable ? 5 : 4} className="p-0">
                  {loadError ? (
                    <ErrorState compact onRetry={load} />
                  ) : emptyView.kind === 'no-results' ? (
                    <NoResultsState
                      compact
                      query={emptyView.query}
                      subject={t('no_results_subject')}
                      onClear={() => {
                        setSearch('');
                        setFilterRole('all');
                      }}
                    />
                  ) : (
                    <EmptyState compact icon={Users} title={t('no_members')} />
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      <AlertDialog open={!!removeId} onOpenChange={() => setRemoveId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remove_dialog_title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('remove_dialog_desc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common_cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRemove}
              className="bg-destructive text-destructive-foreground"
            >
              {t('common_remove')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!changingRole} onOpenChange={() => setChangingRole(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('change_role_dialog_title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('change_role_dialog_desc', {
                role: pendingRole?.displayName ?? pendingRole?.name ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common_cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleChangeRole}>{t('common_confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!managingMember} onOpenChange={(o) => !o && setManagingMember(null)}>
        <DialogContent aria-describedby={undefined} className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('manage_groups_title', {
                name: managingMember?.full_name || managingMember?.email || '',
              })}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            {orgGroups.map((group) => {
              const assignment = groupAssignments[group.id];
              const checked = assignment?.checked ?? false;
              return (
                <div key={group.id} className="flex items-center gap-3">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={(c) =>
                      setGroupAssignments((prev) => ({
                        ...prev,
                        [group.id]: { ...(prev[group.id] ?? UNASSIGNED_GROUP), checked: !!c },
                      }))
                    }
                  />
                  <Label className="flex-1">{group.name}</Label>
                  {checked && (
                    <Select
                      value={assignment?.role ?? 'member'}
                      onValueChange={(v) =>
                        setGroupAssignments((prev) => ({
                          ...prev,
                          [group.id]: { ...(prev[group.id] ?? UNASSIGNED_GROUP), role: v },
                        }))
                      }
                    >
                      <SelectTrigger className="w-32 h-8">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="teacher">{t('role_teacher')}</SelectItem>
                        <SelectItem value="member">{t('role_member')}</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </div>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setManagingMember(null)}>
              {t('common_cancel')}
            </Button>
            <Button onClick={handleSaveGroupMemberships}>{t('common_save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
