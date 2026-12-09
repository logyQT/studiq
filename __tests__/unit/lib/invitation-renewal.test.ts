import {
  INVITATION_RENEW_COOLDOWN_MINUTES,
  invitationExpiryFrom,
  invitationRenewableAt,
} from '@studiq/server/lib/invitation-renewal';
import { describe, expect, it } from 'vitest';

describe('invitation renewal window (#1322)', () => {
  const sentAt = new Date('2026-03-10T12:00:00Z');

  it('opens the cooldown the moment the expiry is set', () => {
    const renewableAt = invitationRenewableAt(invitationExpiryFrom(sentAt));
    expect(renewableAt.getTime() - sentAt.getTime()).toBe(
      INVITATION_RENEW_COOLDOWN_MINUTES * 60_000,
    );
  });

  it('accepts an expired invitation at once', () => {
    expect(invitationRenewableAt('2026-01-01T00:00:00Z').getTime()).toBeLessThan(sentAt.getTime());
  });

  it('reads a string and a date alike', () => {
    const expiry = invitationExpiryFrom(sentAt);
    expect(invitationRenewableAt(expiry.toISOString())).toEqual(invitationRenewableAt(expiry));
  });
});
