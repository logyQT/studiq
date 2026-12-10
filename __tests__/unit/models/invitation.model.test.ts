import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  CreateInviteSchema,
  RenewInviteSchema,
  RenewInvitesSchema,
  UpdateInviteSchema,
} from '@studiq/server/models/invitation.model';
import { describe, expect, it } from 'vitest';

// ADR-0016 §4.5 (#1877): an org invitation names a persona, a class invitation
// names none. The schema rejects the one combination the table's pair CHECK also
// refuses, so neither layer is the first line of defence.

const orgInvite = {
  email: 'john@example.com',
  targetOrgRoleId: '550e8400-e29b-41d4-a716-446655440000',
};

const uuid = (index: number) => `550e8400-e29b-41d4-a716-${String(index).padStart(12, '0')}`;

// Literal bounds, not the exported constant: a test that reads the limit from the
// schema under test passes whatever the limit becomes, including a mutation.
const batchOf = (count: number) => Array.from({ length: count }, (_, index) => uuid(index));

describe('CreateInviteSchema target account type', () => {
  it('accepts an org invitation with and without an explicit persona', () => {
    expect(CreateInviteSchema.safeParse(orgInvite).success).toBe(true);
    expect(
      CreateInviteSchema.safeParse({ ...orgInvite, targetAccountType: 'manager' }).success,
    ).toBe(true);
  });

  it('rejects an unknown persona', () => {
    expect(CreateInviteSchema.safeParse({ ...orgInvite, targetAccountType: 'typo' }).success).toBe(
      false,
    );
  });

  it('accepts a class invitation that names no persona', () => {
    const result = CreateInviteSchema.safeParse({
      ...orgInvite,
      groupId: '550e8400-e29b-41d4-a716-446655440001',
      groupRole: 'member',
    });
    expect(result.success).toBe(true);
  });

  it('rejects a class invitation that carries a persona', () => {
    const result = CreateInviteSchema.safeParse({
      ...orgInvite,
      groupId: '550e8400-e29b-41d4-a716-446655440001',
      groupRole: 'member',
      targetAccountType: 'student',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(['targetAccountType']);
    }
  });
});

describe('UpdateInviteSchema target account type', () => {
  it('accepts a role, a persona, or both', () => {
    expect(UpdateInviteSchema.safeParse({}).success).toBe(true);
    expect(
      UpdateInviteSchema.safeParse({ targetOrgRoleId: '550e8400-e29b-41d4-a716-446655440000' })
        .success,
    ).toBe(true);
    expect(UpdateInviteSchema.safeParse({ targetAccountType: 'educator' }).success).toBe(true);
  });

  it('rejects an unknown persona', () => {
    expect(UpdateInviteSchema.safeParse({ targetAccountType: 'typo' }).success).toBe(false);
  });
});

describe('RenewInviteSchema', () => {
  it('accepts a body with no language', () => {
    expect(RenewInviteSchema.safeParse({}).success).toBe(true);
  });

  it('rejects a language outside pl and en', () => {
    const result = RenewInviteSchema.safeParse({ locale: 'de' });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['locale']);
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.INVALID_INPUT);
    }
  });
});

describe('RenewInvitesSchema', () => {
  it('accepts one id: a single row is a batch of one', () => {
    expect(RenewInvitesSchema.safeParse({ ids: [uuid(1)] }).success).toBe(true);
  });

  it('accepts exactly the maximum batch', () => {
    expect(RenewInvitesSchema.safeParse({ ids: batchOf(100) }).success).toBe(true);
  });

  it('rejects one id over the maximum batch', () => {
    const result = RenewInvitesSchema.safeParse({ ids: batchOf(101) });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['ids']);
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_LONG);
    }
  });

  it('rejects an empty list', () => {
    const result = RenewInvitesSchema.safeParse({ ids: [] });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['ids']);
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_FEW);
    }
  });

  it('rejects an id that is not a UUID', () => {
    const result = RenewInvitesSchema.safeParse({ ids: ['inv-1'] });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(['ids', 0]);
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.UUID_INVALID);
    }
  });
});
