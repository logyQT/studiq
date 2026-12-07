/**
 * A manager holds no personal plan (ADR-0007, limits `0`), so the personal
 * workspace can never become possible for one. Hide the entry; do not disable it.
 */
export function canChoosePersonalScope(accountType: string | undefined | null): boolean {
  return accountType !== 'manager';
}
