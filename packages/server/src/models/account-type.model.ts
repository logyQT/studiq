import { AccountType } from '@studiq/authz';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

/**
 * The two personas a first-run choice can write (ADR-0016 §4.6): the manager is
 * written through the same endpoint from the "I run an institution" link.
 */
export const SetAccountTypeSchema = registry.register(
  'SetAccountTypeRequest',
  z.object({
    accountType: z.enum([AccountType.STUDENT, AccountType.EDUCATOR, AccountType.MANAGER], {
      error: ValidationErrorCode.INVALID_INPUT,
    }),
    // `complete` is onboarding (only while untyped); `change` is settings and is
    // refused while a paid personal plan or an assigned seat depends on the
    // current persona (ADR-0016 §4.12).
    mode: z.enum(['complete', 'change'], { error: ValidationErrorCode.INVALID_INPUT }),
  }),
);
export type SetAccountTypeInput = z.infer<typeof SetAccountTypeSchema>;
