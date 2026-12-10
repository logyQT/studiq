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

  it('is the same instant in every time zone, across a DST change', () => {
    const zone = process.env.TZ;
    try {
      // Europe/Warsaw leaves summer time on 2026-10-25: a calendar week is 7 days and an hour.
      process.env.TZ = 'Europe/Warsaw';
      const sent = new Date('2026-10-24T00:00:00Z');
      const expiry = invitationExpiryFrom(sent);

      expect(expiry.toISOString()).toBe('2026-10-31T00:00:00.000Z');
      expect(invitationRenewableAt(expiry).toISOString()).toBe('2026-10-24T00:10:00.000Z');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
