export const INVITATION_TTL_DAYS = 7;
/** One renewal per invitation in this window, so the action cannot flood an address. */
export const INVITATION_RENEW_COOLDOWN_MINUTES = 10;

const DAY_MS = 86_400_000;

/**
 * The expiry of an invitation that is sent at `from`. Absolute time, not calendar days: the
 * browser reads this value back to decide the cooldown, and a calendar day differs between
 * time zones across a DST change (#1322).
 */
export function invitationExpiryFrom(from: Date): Date {
  return new Date(from.getTime() + INVITATION_TTL_DAYS * DAY_MS);
}

/**
 * The first moment at which a renewal is accepted. The expiry also records the last send, so the
 * cooldown reads from it: the server and the invitation table use this one predicate (#1322).
 * Pure instant arithmetic, so the server and a browser in any zone agree to the millisecond.
 */
export function invitationRenewableAt(expiresAt: Date | string): Date {
  const sentAt = new Date(expiresAt).getTime() - INVITATION_TTL_DAYS * DAY_MS;
  return new Date(sentAt + INVITATION_RENEW_COOLDOWN_MINUTES * 60_000);
}

/**
 * The stored expiry below which a renewal at `now` is accepted: the inverse of
 * `invitationRenewableAt`, so the write's condition and the deadline the list
 * sends to the browser are the same rule (#1322).
 */
export function invitationRenewalCutoff(now: Date): Date {
  return new Date(
    now.getTime() + INVITATION_TTL_DAYS * DAY_MS - INVITATION_RENEW_COOLDOWN_MINUTES * 60_000,
  );
}
