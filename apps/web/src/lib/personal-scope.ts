/**
 * A manager holds no personal plan (ADR-0007, limits `0`), so the personal
 * workspace can never become possible for one. Hide the entry; do not disable it.
 */
export function canChoosePersonalScope(accountType: string | undefined | null): boolean {
  return accountType !== 'manager';
}

/**
 * The personal workspace is active exactly when no organization is: `activeOrg`
 * is the switcher's own answer, so the `activeScope` cookie and the membership
 * count cannot contradict it. A manager never holds the workspace, so it is
 * never active for one.
 */
export function isPersonalWorkspaceActive(
  activeOrg: { id: string } | null | undefined,
  accountType: string | undefined | null,
): boolean {
  return !activeOrg && canChoosePersonalScope(accountType);
}
