import { AccountType, isAccountType } from '@studiq/authz';
import { isRecord } from '@/lib/unknown-value';

/**
 * The persona a verified access-token payload carries.
 *
 * `/auth/me` reads the claim from the token, never from the user row:
 * `getUser()` answers the current row even when the cookie is older, so using
 * it here would turn a stale session into proof of a claim it does not carry
 * (ADR-0016 §4.3). A payload with no valid `app_metadata.account_type` is
 * untyped, which is a real answer and not an error.
 */
export function readClaimedAccountType(payload: unknown): AccountType | null {
  if (!isRecord(payload)) return null;

  const appMetadata = payload.app_metadata;
  if (!isRecord(appMetadata)) return null;

  const accountType = appMetadata.account_type;
  return isAccountType(accountType) ? accountType : null;
}
