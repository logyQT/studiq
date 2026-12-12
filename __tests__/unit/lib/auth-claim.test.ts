import { AccountType } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import { readClaimedAccountType } from '@/lib/auth-claim';

/**
 * The claim reader narrows the untrusted token payload. It is the only place
 * that decides what the token says, so an unknown value must be untyped rather
 * than passed through as a persona.
 */
describe('readClaimedAccountType', () => {
  it('reads the persona a verified payload carries', () => {
    expect(readClaimedAccountType({ app_metadata: { account_type: 'educator' } })).toBe(
      AccountType.EDUCATOR,
    );
  });

  it('answers null for a payload without app_metadata', () => {
    expect(readClaimedAccountType({ sub: 'user-1' })).toBeNull();
  });

  it('answers null for an account type outside the enum', () => {
    expect(readClaimedAccountType({ app_metadata: { account_type: 'admin' } })).toBeNull();
  });

  it('answers null for a non-object payload', () => {
    expect(readClaimedAccountType(null)).toBeNull();
    expect(readClaimedAccountType('student')).toBeNull();
  });
});
