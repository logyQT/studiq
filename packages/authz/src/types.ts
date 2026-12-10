export type Nullable<T> = T | null;

export enum AccountType {
  STUDENT = 'student',
  EDUCATOR = 'educator',
  MANAGER = 'manager',
}

/**
 * Narrows the untrusted `app_metadata.account_type` claim. It lives beside the
 * enum so the proxy, the guards and the services share one predicate: a Proxy
 * must not import the server authz module, which pulls the Supabase server
 * client, and a second list would let the two answers drift.
 */
export function isAccountType(value: unknown): value is AccountType {
  return (
    value === AccountType.STUDENT || value === AccountType.EDUCATOR || value === AccountType.MANAGER
  );
}
