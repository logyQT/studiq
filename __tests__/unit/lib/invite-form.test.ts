import { AccountType } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import {
  defaultAccountTypeForRole,
  emptyInviteRow,
  inviteRoleUpdate,
  inviteRowError,
} from '@/lib/invite-form';

describe('invitation row account-type defaults', () => {
  it.each([
    ['teacher', AccountType.EDUCATOR],
    ['admin', AccountType.EDUCATOR],
    ['member', AccountType.STUDENT],
  ])('defaults the %s role to %s', (roleName, expected) => {
    expect(defaultAccountTypeForRole(roleName)).toBe(expected);
  });

  it.each(['assistant', '', undefined])('has no default for custom role %s', (roleName) => {
    expect(defaultAccountTypeForRole(roleName)).toBeNull();
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'has no default for prototype-key role %s and requires an explicit type',
    (roleName) => {
      const defaultType = defaultAccountTypeForRole(roleName);
      expect(defaultType).toBeNull();
      const row = {
        email: 'person@example.com',
        orgRoleId: 'role-custom',
        targetAccountType: defaultType ?? '',
      };
      expect(inviteRowError(row)).toBe('missing_account_type');
      expect(inviteRowError({ ...row, targetAccountType: AccountType.EDUCATOR })).toBeNull();
    },
  );

  it('starts a blank row without any account type', () => {
    expect(emptyInviteRow()).toEqual({ email: '', orgRoleId: '', targetAccountType: '' });
  });
});

describe('invitation row validation', () => {
  const base = {
    email: 'person@example.com',
    orgRoleId: 'role-1',
    targetAccountType: AccountType.EDUCATOR,
  } as const;

  it('ignores a completely blank row', () => {
    expect(inviteRowError(emptyInviteRow())).toBeNull();
  });

  it('flags an address without a role first', () => {
    expect(inviteRowError({ ...base, orgRoleId: '', targetAccountType: '' })).toBe('missing_role');
  });

  it('flags a role without an address', () => {
    expect(inviteRowError({ ...base, email: '  ' })).toBe('missing_email');
  });

  it('requires an account type when the role names no default', () => {
    expect(inviteRowError({ ...base, targetAccountType: '' })).toBe('missing_account_type');
  });

  it('treats a trimmed one-character address as present', () => {
    expect(inviteRowError({ ...base, email: 'a' })).toBeNull();
    expect(inviteRowError({ ...base, email: '  a  ' })).toBeNull();
    expect(inviteRowError({ ...base, email: 'a', orgRoleId: '', targetAccountType: '' })).toBe(
      'missing_role',
    );
  });

  it('accepts a row with email, role and an account type', () => {
    expect(inviteRowError(base)).toBeNull();
  });
});

describe('pending invitation role edits', () => {
  it('names the role default explicitly for a known role', () => {
    expect(inviteRoleUpdate('role-admin', 'admin')).toEqual({
      targetOrgRoleId: 'role-admin',
      targetAccountType: AccountType.EDUCATOR,
    });
    expect(inviteRoleUpdate('role-member', 'member')).toEqual({
      targetOrgRoleId: 'role-member',
      targetAccountType: AccountType.STUDENT,
    });
  });

  it('carries no explicit type for a custom role (the server refuses it)', () => {
    expect(inviteRoleUpdate('role-custom', 'assistant')).toEqual({
      targetOrgRoleId: 'role-custom',
    });
  });
});
