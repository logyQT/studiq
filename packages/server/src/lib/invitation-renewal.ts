export const INVITATION_TTL_DAYS = 7;
/** One renewal per invitation in this window, so the action cannot flood an address. */
export const INVITATION_RENEW_COOLDOWN_MINUTES = 10;

/** The expiry of an invitation that is sent at `from`. */
export function invitationExpiryFrom(from: Date): Date {
  const expiresAt = new Date(from);
  expiresAt.setDate(expiresAt.getDate() + INVITATION_TTL_DAYS);
  return expiresAt;
}

/**
 * The first moment at which a renewal is accepted. The expiry also records the last send, so the
 * cooldown reads from it: the server and the invitation table use this one predicate (#1322).
 */
export function invitationRenewableAt(expiresAt: Date | string): Date {
  const renewableAt = new Date(expiresAt);
  renewableAt.setDate(renewableAt.getDate() - INVITATION_TTL_DAYS);
  renewableAt.setMinutes(renewableAt.getMinutes() + INVITATION_RENEW_COOLDOWN_MINUTES);
  return renewableAt;
}
