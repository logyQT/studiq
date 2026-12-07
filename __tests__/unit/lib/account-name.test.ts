import { describe, expect, it } from 'vitest';
import { resolveAccountName } from '@/lib/account-name';

describe('resolveAccountName (#1751)', () => {
  it('prefers the profile name over the metadata name', () => {
    expect(
      resolveAccountName({
        profileName: 'Anna Nowak',
        metadataName: 'Anna Kowalska',
        email: 'anna@example.com',
      }),
    ).toBe('Anna Nowak');
  });

  it('falls back to the sign-up metadata while the profile read is pending', () => {
    expect(
      resolveAccountName({
        profileName: undefined,
        metadataName: 'Anna Kowalska',
        email: 'anna@example.com',
      }),
    ).toBe('Anna Kowalska');
  });

  it('falls back to the metadata name when the profile row carries no name', () => {
    expect(
      resolveAccountName({
        profileName: null,
        metadataName: 'Anna Kowalska',
        email: 'anna@example.com',
      }),
    ).toBe('Anna Kowalska');
  });

  it('uses the e-mail prefix when neither name is present', () => {
    expect(
      resolveAccountName({ profileName: null, metadataName: undefined, email: 'anna@example.com' }),
    ).toBe('anna');
  });

  it('uses the provided fallback when every source is empty', () => {
    expect(resolveAccountName({ profileName: null, metadataName: '', email: null })).toBe('');
    expect(
      resolveAccountName({
        profileName: null,
        metadataName: '   ',
        email: null,
        fallback: 'Użytkownik',
      }),
    ).toBe('Użytkownik');
  });

  it('ignores a whitespace-only profile name', () => {
    expect(
      resolveAccountName({ profileName: '   ', metadataName: 'Anna Kowalska', email: 'anna@x' }),
    ).toBe('Anna Kowalska');
  });
});
