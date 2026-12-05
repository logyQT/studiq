import { defaultGroupRole, type GroupMemberOption, type GroupMemberRole } from '@/lib/group-role';

/** The key the groups API resolved for one row; each control is gated on it. */
export type GroupManageVia = 'group.manage' | 'group.member.manage' | null;

/** One row of `GET /api/v1/organization/groups`. */
export interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  /** Nullable column (`DEFAULT now()`); a hand-inserted row can lack it. */
  created_at: string | null;
  /** Includes teachers, the same as the list's members column. */
  memberCount: number;
  teacherCount: number;
  manageVia: GroupManageVia;
}

/** One row of `GET /api/v1/organization/groups/{id}/members`. */
export interface GroupMember {
  userId: string;
  role: GroupMemberRole;
}

/** The two dashboards that host the shared groups list. */
export type GroupArea = 'edu' | 'manage';

export const GROUP_AREA_BASE: Record<GroupArea, string> = {
  edu: '/edu/groups',
  manage: '/manage/groups',
};

/** The detail URL inside the area the caller came from. */
export function groupDetailHref(area: GroupArea, groupId: string): string {
  return `${GROUP_AREA_BASE[area]}/${groupId}`;
}

/** The list row for `id`, or `null` when the active org has no such group. */
export function findGroup(rows: readonly GroupSummary[], id: string): GroupSummary | null {
  for (const row of rows) {
    if (row.id === id) return row;
  }
  return null;
}

export type GroupView =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'not-found' }
  | { kind: 'ready'; group: GroupSummary };

/**
 * The page state for one group id. The group is resolved from the list, which
 * is already RLS-scoped to the active org and to `group.read`: an id that is
 * unknown or belongs to another org is absent, and absence is the answer. The
 * page never calls a `GET /groups/{id}` that does not exist.
 */
export function resolveGroupView(input: {
  isLoading: boolean;
  isError: boolean;
  rows: readonly GroupSummary[] | undefined;
  id: string;
}): GroupView {
  if (input.isLoading) return { kind: 'loading' };
  if (input.isError) return { kind: 'error' };
  const group = findGroup(input.rows ?? [], input.id);
  if (group) return { kind: 'ready', group };
  return { kind: 'not-found' };
}

/** What the addable-members probe answered: 403 is a capability answer. */
export type AddableProbe = 'pending' | 'granted' | 'forbidden';

export interface GroupAccess {
  /** Rename, re-describe and delete need `group.manage`. */
  canEditGroup: boolean;
  /** Add, remove, role and roster save need `group.member.manage`. */
  canWriteRoster: boolean;
}

/**
 * `manageVia` is the API's per-row answer, so `group.manage` does not imply
 * `group.member.manage` on a custom role. The addable probe settles it: a 403
 * means the roster renders read-only and no write control appears.
 */
export function resolveGroupAccess(manageVia: GroupManageVia, addable: AddableProbe): GroupAccess {
  const canManageRoster = manageVia === 'group.manage' || manageVia === 'group.member.manage';
  return {
    canEditGroup: manageVia === 'group.manage',
    canWriteRoster: canManageRoster && addable !== 'forbidden',
  };
}

/** The same limits `UpdateGroupSchema` enforces: trim, non-empty, 3 to 64. */
export function groupNameError(name: string): 'required' | 'too_short' | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return 'required';
  if (trimmed.length < 3) return 'too_short';
  return null;
}

/** The draft one section owns; nothing is sent until its Save. */
export interface RosterEdit {
  add: readonly string[];
  remove: readonly string[];
  roles: Readonly<Record<string, GroupMemberRole>>;
}

/**
 * One wholesale payload for `PUT /members`. Both sections start from the same
 * confirmed roster, so a save from one section keeps every change the other has
 * already saved; an unsaved draft in the other section is not applied.
 */
export function buildRosterPayload(
  confirmed: readonly GroupMember[],
  edit: RosterEdit,
  options: readonly Pick<GroupMemberOption, 'value' | 'orgRoleName'>[],
): { members: GroupMember[] } {
  const removed = new Set(edit.remove);
  const members: GroupMember[] = [];

  for (const member of confirmed) {
    if (removed.has(member.userId)) continue;
    members.push({ userId: member.userId, role: edit.roles[member.userId] ?? member.role });
  }

  for (const userId of edit.add) {
    if (removed.has(userId)) continue;
    if (members.some((member) => member.userId === userId)) continue;
    const orgRoleName = options.find((option) => option.value === userId)?.orgRoleName;
    members.push({ userId, role: edit.roles[userId] ?? defaultGroupRole(orgRoleName) });
  }

  return { members };
}

/**
 * The human label for a member id. An id with no label source (a member who
 * left the org, or a caller who may not read the org roster) falls back to the
 * neutral `former_member` copy — never to the raw UUID.
 */
export function memberLabel(
  userId: string,
  labels: Readonly<Record<string, string>>,
  fallback: string,
): string {
  const label = labels[userId]?.trim();
  return label ? label : fallback;
}

/** `Name (email)` when a name exists, `email` otherwise. */
export function rosterLabel(fullName: string | null | undefined, email: string): string {
  return fullName ? `${fullName} (${email})` : email;
}
