import { FinalizeSetupSchema, SetupEventSchema } from '@studiq/server/models/setup.model';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0016 §4.1/§4.5 (#1877): an untyped caller carrying an invitation joins
 * directly, and the accept writes the persona from the invitation row. The
 * packet therefore carries no `accountType` on that one path; every other path
 * still needs it, because `create` and `skip` have no invitation to read.
 */

const JOIN_TOKEN = '85ffeb378fd48ec4974c9f12a610a1bc';

const joinWithoutType = {
  action: 'join',
  join: { token: JOIN_TOKEN },
  idempotencyKey: 'key-12345678',
};

describe('FinalizeSetupSchema — the persona is required except on an untyped join', () => {
  it('accepts a join with the invitation token and no persona', () => {
    expect(FinalizeSetupSchema.safeParse(joinWithoutType).success).toBe(true);
  });

  it('accepts the same join when a typed caller sends its claim', () => {
    expect(
      FinalizeSetupSchema.safeParse({ ...joinWithoutType, accountType: 'educator' }).success,
    ).toBe(true);
  });

  it('refuses a create without a persona', () => {
    const result = FinalizeSetupSchema.safeParse({
      action: 'create',
      create: { name: 'Klasa 2B' },
      idempotencyKey: 'key-12345678',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(['accountType']);
  });

  it('refuses a skip without a persona', () => {
    const result = FinalizeSetupSchema.safeParse({
      action: 'skip',
      idempotencyKey: 'key-12345678',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(['accountType']);
  });

  it('refuses a join without a persona when no token travels', () => {
    const result = FinalizeSetupSchema.safeParse({
      action: 'join',
      idempotencyKey: 'key-12345678',
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(['accountType']);
  });

  it('still refuses an unknown persona', () => {
    expect(FinalizeSetupSchema.safeParse({ ...joinWithoutType, accountType: 'typo' }).success).toBe(
      false,
    );
  });
});

describe('SetupEventSchema — bounded failure reasons', () => {
  it('accepts the class-invite failure reason', () => {
    expect(
      SetupEventSchema.safeParse({ event: 'setup.join_failed', reason: 'class-invite' }).success,
    ).toBe(true);
  });

  it('accepts each documented failure reason for both failure events', () => {
    for (const reason of [
      'invalid-code',
      'expired-code',
      'class-invite',
      'org-full',
      'server',
      'network',
    ]) {
      for (const event of ['setup.join_failed', 'setup.create_failed']) {
        expect(SetupEventSchema.safeParse({ event, reason }).success).toBe(true);
      }
    }
  });
});
