import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { RenewInvitesSchema, RenewInviteSchema } from '@studiq/server/models/invitation.model';
import { describe, expect, it } from 'vitest';

const uuid = (index: number) => `550e8400-e29b-41d4-a716-${String(index).padStart(12, '0')}`;

// Literal bounds, not the exported constant: a test that reads the limit from the
// schema under test passes whatever the limit becomes, including a mutation.
const batchOf = (count: number) => Array.from({ length: count }, (_, index) => uuid(index));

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
