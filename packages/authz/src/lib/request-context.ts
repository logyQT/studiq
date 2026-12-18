import type { AccountType, Nullable } from '../types';
import type { PermissionScope } from './permissions';

/** A `group_members.role` value, as the table's CHECK constraint allows it. */
export type GroupRole = 'teacher' | 'member';

export const GROUP_ROLES: readonly GroupRole[] = ['teacher', 'member'];

export function isGroupRole(value: unknown): value is GroupRole {
  return value === 'teacher' || value === 'member';
}

/** Which workspace the caller's last request named. `unset` is first-run. */
export type ActiveScope = 'org' | 'personal' | 'unset';

/**
 * The caller of a session-only route (ADR-0016 §4.2): a proven user with no
 * persona claim. It carries no account type and no permission scopes on
 * purpose — a handler that receives one cannot authorize on authority it has
 * not resolved, so the wider guard cannot quietly widen authority.
 */
export interface SessionContext {
  traceId: string;
  userId: string;
  url: string;
  method: string;
}

export interface RequestContext {
  traceId: string;
  userId: string;
  accountType: AccountType;
  orgRoleId: string | null;
  activeOrgId: Nullable<string>;
  url: string;
  method: string;
  /**
   * Group memberships in the active org only, and `groupRoles`' keys — the two
   * are built from one read so they cannot disagree. Both are empty with no
   * active org (ADR-0015 §7.1: no union of group roles across orgs).
   */
  groupIds: string[];
  groupRoles: Readonly<Record<string, GroupRole>>;
  permissionScopes: Partial<Record<string, PermissionScope>>;
  /**
   * The staging BYOK flag, read from `app_metadata.ai_byok` — server-owned,
   * user-writable metadata is never consulted. Optional so an existing context
   * literal still type-checks; every gate requires `=== true`.
   */
  byokEnabled?: boolean;
}
