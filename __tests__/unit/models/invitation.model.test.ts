import { CreateInviteSchema, UpdateInviteSchema } from '@studiq/server/models/invitation.model';
import { describe, expect, it } from 'vitest';

// ADR-0016 §4.5 (#1877): an org invitation names a persona, a class invitation
// names none. The schema rejects the one combination the table's pair CHECK also
// refuses, so neither layer is the first line of defence.

const orgInvite = {
  email: 'john@example.com',
  targetOrgRoleId: '550e8400-e29b-41d4-a716-446655440000',
};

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
