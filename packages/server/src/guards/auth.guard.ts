/**
 * A caller is signed in when the session carries a user. The proxy decides this
 * from a decoded session cookie as well as from `updateSession`'s user, so the
 * check only needs the id that both shapes carry.
 */
export function authGuard(user: { id: string } | null) {
  return !!user;
}
