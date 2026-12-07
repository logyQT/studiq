export interface AccountNameSources {
  /**
   * The caller's name from `profiles.full_name`. `undefined` while the read is
   * pending, `null` when the row carries no name.
   */
  profileName?: string | null;
  /** `user_metadata.name`, the sign-up name. Only a fallback — never the account name. */
  metadataName?: unknown;
  email?: string | null;
  /** Rendered when every source is empty. */
  fallback?: string;
}

/**
 * The account name is `profiles.full_name` — the value every roster reads. The
 * sign-up metadata name is only a loading fallback (and the last resort for a
 * row that predates the backfill), so the name neither shows a previous rename
 * nor flashes empty while the profile read is pending (#1751).
 */
export function resolveAccountName({
  profileName,
  metadataName,
  email,
  fallback = '',
}: AccountNameSources): string {
  const profile = profileName?.trim();
  if (profile) return profile;

  if (typeof metadataName === 'string' && metadataName.trim() !== '') return metadataName;

  return email?.split('@')[0] || fallback;
}
