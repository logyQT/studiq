import { AccountType } from '@studiq/authz';

/** One invitation form row on `/manage/invites`. */
export interface InviteRow {
  email: string;
  orgRoleId: string;
  /** The persona the invited account receives; empty until a role or the inviter names one. */
  targetAccountType: AccountType | '';
}

export type InviteRowError = 'missing_email' | 'missing_role' | 'missing_account_type';

/**
 * The persona an organization invitation defaults to for a target role
 * (`teacher`/`admin` → educator, `member` → student; ADR-0016 §4.5). The map
 * mirrors the server's `defaultAccountTypeForRole`; a custom role has no signal,
 * so it returns `null` and the form requires the inviter's explicit choice.
 */
const DEFAULT_ACCOUNT_TYPE_BY_ROLE: Readonly<Record<string, AccountType>> = {
  teacher: AccountType.EDUCATOR,
  admin: AccountType.EDUCATOR,
  member: AccountType.STUDENT,
};

export function defaultAccountTypeForRole(roleName: string | undefined): AccountType | null {
  const accountType =
    roleName !== undefined && Object.hasOwn(DEFAULT_ACCOUNT_TYPE_BY_ROLE, roleName)
      ? DEFAULT_ACCOUNT_TYPE_BY_ROLE[roleName]
      : undefined;
  return accountType === undefined ? null : accountType;
}

export function emptyInviteRow(): InviteRow {
  return { email: '', orgRoleId: '', targetAccountType: '' };
}

/**
 * A row is either fully valid or explicitly flagged. A completely blank row is
 * ignored (the form always keeps one), but a half-filled one must never be
 * dropped silently: the previous `.filter()` sent the other rows and reported
 * success for a batch that never included this person (MGR-INV-02).
 */
export function inviteRowError(row: InviteRow): InviteRowError | null {
  const hasEmail = row.email.trim().length > 0;
  const hasRole = Boolean(row.orgRoleId);
  const hasType = Boolean(row.targetAccountType);
  if (!hasEmail && !hasRole && !hasType) return null;
  if (!hasEmail) return 'missing_email';
  if (!hasRole) return 'missing_role';
  if (!hasType) return 'missing_account_type';
  return null;
}

/**
 * The update body for a pending invitation's role edit. A known target role
 * carries its default persona explicitly so the stored pair stays consistent; a
 * custom role names none, and the server's refusal is shown inline.
 */
export function inviteRoleUpdate(
  orgRoleId: string,
  roleName: string | undefined,
): { targetOrgRoleId: string; targetAccountType?: AccountType } {
  const targetAccountType = defaultAccountTypeForRole(roleName);
  return targetAccountType
    ? { targetOrgRoleId: orgRoleId, targetAccountType }
    : { targetOrgRoleId: orgRoleId };
}
