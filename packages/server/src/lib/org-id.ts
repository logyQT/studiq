/**
 * The canonical spelling of an organization id.
 *
 * PostgREST returns uuids in lowercase (RFC 4122 preferred form), while the
 * `active_org_id` cookie is stored verbatim. A request can therefore carry
 * `…00000E` against rows that carry `…00000e`, and Postgres compares the two as
 * equal. JavaScript does not. Compare the canonical form, never the bytes the
 * client sent.
 *
 * The keys are uuids; this helper folds hex case only. It does not validate: a
 * value that is not a uuid stays what it is (see `withAuth` for the resulting
 * behaviour).
 */
export function normalizeOrgId(value: string): string {
  return value.toLowerCase();
}

/** Same organization under any hex case. A different uuid never matches. */
export function sameOrgId(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null || b == null) return false;
  return a.toLowerCase() === b.toLowerCase();
}
