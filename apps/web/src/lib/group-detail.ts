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
 * `group.member.manage` on a custom role. The addable probe settles it: the
 * roster renders read-only until the probe answers, and a 403 keeps it read-only.
 */
export function resolveGroupAccess(manageVia: GroupManageVia, addable: AddableProbe): GroupAccess {
  const canManageRoster = manageVia === 'group.manage' || manageVia === 'group.member.manage';
  return {
    canEditGroup: manageVia === 'group.manage',
    canWriteRoster: canManageRoster && addable === 'granted',
  };
}

/**
 * The ids the add dialog must not offer: everyone on the page, which is the
 * confirmed roster plus the people added in the unsaved draft. A draft addition
 * that is not in this set reads unchecked, so a reopen offers the same person
 * twice and "Add N people" can add fewer than N.
 */
export function rosterTakenIds(
  confirmed: readonly GroupMember[],
  edit: RosterEdit,
): ReadonlySet<string> {
  const taken = new Set(confirmed.map((member) => member.userId));
  for (const userId of edit.add) taken.add(userId);
  return taken;
}

/**
 * The keyboard event shape the Escape handlers read. A DOM `KeyboardEvent`
 * satisfies it, and a test can pass a plain object.
 */
export interface EscapeEvent {
  key: string;
  defaultPrevented: boolean;
}

/**
 * Escape cancels the header edit. A popup that consumed the key first (an open
 * select, a dialog) sets `defaultPrevented`, and the edit stays open.
 */
export function isHeaderEscape(event: EscapeEvent): boolean {
  return event.key === 'Escape' && !event.defaultPrevented;
}

/**
 * Escape cancels a dirty roster draft. A draft with no change is left alone, and
 * a popup that consumed the key first keeps the draft too.
 */
export function isRosterEscape(event: EscapeEvent, dirty: boolean): boolean {
  return dirty && event.key === 'Escape' && !event.defaultPrevented;
}

/** The same limits `UpdateGroupSchema` enforces: trim, non-empty, 3 to 64. */
export function groupNameError(name: string): 'required' | 'too_short' | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return 'required';
  if (trimmed.length < 3) return 'too_short';
  return null;
}

/** The roster draft; nothing is sent until the one Save. */
export interface RosterEdit {
  add: readonly string[];
  remove: readonly string[];
  roles: Readonly<Record<string, GroupMemberRole>>;
}

/** One rendered roster row: a confirmed member or a person added in the draft. */
export interface RosterRow {
  userId: string;
  role: GroupMemberRole;
  /** Added in this draft and not yet saved. */
  added: boolean;
  /** Marked for removal; the row stays visible until the save. */
  removed: boolean;
}

/**
 * The rows the roster shows. A confirmed row keeps its saved role until the
 * draft overrides it; a person added in the draft gets the role their org role
 * implies (org teacher → group teacher, everyone else → member). The row is the
 * single source for both the visible default and the payload, so the role the
 * manager sees is the role the save sends.
 */
export function buildRosterRows(
  confirmed: readonly GroupMember[],
  edit: RosterEdit,
  options: readonly Pick<GroupMemberOption, 'value' | 'orgRoleName'>[],
): RosterRow[] {
  const removed = new Set(edit.remove);
  const rows: RosterRow[] = confirmed.map((member) => ({
    userId: member.userId,
    role: edit.roles[member.userId] ?? member.role,
    added: false,
    removed: removed.has(member.userId),
  }));

  for (const userId of edit.add) {
    if (removed.has(userId)) continue;
    if (rows.some((row) => row.userId === userId)) continue;
    const orgRoleName = options.find((option) => option.value === userId)?.orgRoleName;
    rows.push({
      userId,
      role: edit.roles[userId] ?? defaultGroupRole(orgRoleName),
      added: true,
      removed: false,
    });
  }

  return rows;
}

/** One wholesale payload for `PUT /members`, built from the same rows. */
export function buildRosterPayload(
  confirmed: readonly GroupMember[],
  edit: RosterEdit,
  options: readonly Pick<GroupMemberOption, 'value' | 'orgRoleName'>[],
): { members: GroupMember[] } {
  return {
    members: buildRosterRows(confirmed, edit, options)
      .filter((row) => !row.removed)
      .map(({ userId, role }) => ({ userId, role })),
  };
}

/** True when the draft would change the saved roster. */
export function rosterChanged(confirmed: readonly GroupMember[], edit: RosterEdit): boolean {
  if (edit.remove.length > 0) return true;
  const confirmedIds = new Set(confirmed.map((member) => member.userId));
  if (edit.add.some((userId) => !confirmedIds.has(userId))) return true;
  return confirmed.some(
    (member) =>
      edit.roles[member.userId] !== undefined && edit.roles[member.userId] !== member.role,
  );
}

/** A member's identity from whatever label source answered for the active org. */
export interface RosterPerson {
  name: string | null;
  email: string;
}

/**
 * `Name (email)` when a name exists, `email` otherwise, and the neutral fallback
 * for an id no label source returned (a member who left the org, or a caller who
 * may not read the org roster) — never the raw UUID.
 */
export function personLabel(person: RosterPerson | undefined, fallback: string): string {
  if (!person) return fallback;
  const name = person.name?.trim();
  return name ? `${name} (${person.email})` : person.email;
}

/** The event `returnFocusToPicker` reads: a close handler's veto and no more. */
export interface CloseFocusEvent {
  preventDefault(): void;
}

/** Anything that can take focus. A plain proxy has no node, so no connection state. */
interface FocusTarget {
  focus(): void;
  isConnected?: boolean;
}

/**
 * The add-members surface is controlled by state, not by a Radix `Trigger`, so
 * its close leaves focus on `<body>` unless the button that opened it takes it
 * back. Radix runs this handler before its own close behaviour. A detached
 * button cannot take focus — an empty roster remounts it in the header when the
 * picker confirms — so `fallback` takes it instead. With neither, the default
 * close behaviour stands.
 */
export function returnFocusToPicker(
  event: CloseFocusEvent,
  target: FocusTarget | null,
  fallback: FocusTarget | null = null,
): void {
  const destination = target?.isConnected === false ? fallback : (target ?? fallback);
  if (!destination) return;
  event.preventDefault();
  destination.focus();
}
