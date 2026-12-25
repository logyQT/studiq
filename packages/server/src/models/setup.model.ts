import { AccountType } from '@studiq/authz';
import type { SignupIntent } from '@studiq/server/lib/signup-intent';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

/** The action step's three outcomes (ADR-0016 §4.6). */
export const SETUP_ACTIONS = ['join', 'create', 'skip'] as const;
export type SetupAction = (typeof SETUP_ACTIONS)[number];

/**
 * The closed event set of ADR-0016 §4.11. A caller cannot introduce a name, so
 * the funnel query can never meet an event it does not know.
 */
export const SETUP_EVENTS = [
  'setup.started',
  'setup.persona_selected',
  'setup.persona_completed',
  'setup.action_selected',
  'setup.join_completed',
  'setup.create_completed',
  'setup.completed',
  'setup.join_failed',
  'setup.create_failed',
  'setup.checklist_completed',
  'setup.checklist_dismissed',
] as const;

/** Bounded failure reasons; the invite token is never a field. */
export const SETUP_EVENT_REASONS = [
  'invalid-code',
  'expired-code',
  'class-invite',
  'org-full',
  'server',
  'network',
] as const;

const AccountTypeEnum = z.enum([AccountType.STUDENT, AccountType.EDUCATOR, AccountType.MANAGER], {
  error: ValidationErrorCode.INVALID_INPUT,
});

/**
 * `POST /api/v1/setup/finalize` — the one packet the confirm button sends.
 *
 * The persona is required in every action so the write order can start there:
 * the action needs a typed claim, and the storage refuses an untyped actor.
 * The one exception is a join: an untyped caller carrying an org invitation is
 * typed by the invitation row, so the packet sends no `accountType` and the
 * service reads it (ADR-0016 §4.1, §4.5). A join without a token has nothing to
 * read, so the field stays required there.
 * `connect` body validation is stricter than the schema can express, so the
 * action-specific payload is checked in `superRefine` and never in the service.
 */
export const FinalizeSetupSchema = registry.register(
  'FinalizeSetupRequest',
  z
    .object({
      accountType: AccountTypeEnum.optional(),
      action: z.enum(SETUP_ACTIONS, { error: ValidationErrorCode.INVALID_INPUT }),
      join: z
        .object({
          token: z
            .string({ error: ValidationErrorCode.REQUIRED })
            .trim()
            .min(1, { error: ValidationErrorCode.REQUIRED }),
        })
        .optional(),
      create: z
        .object({
          name: z
            .string({ error: ValidationErrorCode.REQUIRED })
            .trim()
            .min(1, { error: ValidationErrorCode.REQUIRED })
            .max(64, { error: ValidationErrorCode.TOO_LONG }),
        })
        .optional(),
      idempotencyKey: z
        .string({ error: ValidationErrorCode.REQUIRED })
        .trim()
        .min(8, { error: ValidationErrorCode.TOO_SHORT })
        .max(128, { error: ValidationErrorCode.TOO_LONG }),
    })
    .superRefine((value, ctx) => {
      if (value.action === 'join' && !value.join) {
        ctx.addIssue({
          code: 'custom',
          path: ['join'],
          message: ValidationErrorCode.REQUIRED,
        });
      }
      // The persona is absent only where an invitation can answer instead: a
      // join that carries the token the accept reads.
      if (value.accountType === undefined && !(value.action === 'join' && value.join)) {
        ctx.addIssue({
          code: 'custom',
          path: ['accountType'],
          message: ValidationErrorCode.REQUIRED,
        });
      }
      if (value.action === 'create' && !value.create) {
        ctx.addIssue({
          code: 'custom',
          path: ['create'],
          message: ValidationErrorCode.REQUIRED,
        });
      }
    }),
);
export type FinalizeSetupInput = z.infer<typeof FinalizeSetupSchema>;

/**
 * `POST /api/v1/setup/events` — a closed event plus bounded labels. No free
 * text and no token field: the log record cannot carry a credential.
 */
export const SetupEventSchema = registry.register(
  'SetupEventRequest',
  z.object({
    event: z.enum(SETUP_EVENTS, { error: ValidationErrorCode.INVALID_INPUT }),
    persona: AccountTypeEnum.optional(),
    action: z.enum(SETUP_ACTIONS, { error: ValidationErrorCode.INVALID_INPUT }).optional(),
    reason: z.enum(SETUP_EVENT_REASONS, { error: ValidationErrorCode.INVALID_INPUT }).optional(),
  }),
);
export type SetupEventInput = z.infer<typeof SetupEventSchema>;

export type SetupDestination = '/app' | '/edu' | '/manage';

export interface FinalizeSetupResult {
  destination: SetupDestination;
  organizationId: string | null;
}

export interface SetupStateResult {
  accountType: AccountType | null;
  setupCompletedAt: string | null;
  signupIntent: SignupIntent | null;
}
