import { registry, z } from '@studiq/server/lib/zod';
import { OptionalLocaleSchema } from './locale.model';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';

/**
 * `POST /api/v1/stripe/create-checkout-session` body (#662 §5.1).
 *
 * The field is a catalog plan **key** (`plus`, `hub`, …), not a UUID. Amounts,
 * currencies, price ids and customer ids are resolved server-side and are not
 * accepted from the client.
 */
export const CreateCheckoutSessionSchema = registry.register(
  'CreateCheckoutSessionRequest',
  z.object({
    planKey: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
    orgId: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
    locale: OptionalLocaleSchema,
  }),
);

/**
 * Body of the (mock) Stripe webhook: the fields of a
 * `checkout.session.completed` event the service is allowed to read. The
 * caller identity is checked against `ctx.userId`, never trusted from here.
 *
 * `kind: 'pool'` is a seat-pool purchase (#1511): `quantity` is then required
 * and is the number of paid seats. `kind: 'pool_quantity'` is the paid seat
 * increase the mock Checkout form completes (#1511 PR4): it names the pool and
 * the paid count the increase moves to. `kind: 'pool_tier'` is a licence-tier
 * move of a pool (#1511 PR5): it names the pool, the tier it moved from and the
 * difference it paid. `kind: 'plan_change'` is the difference an upgrade paid in
 * the simulation (#1610): it names the plan it moved from and the minor units
 * it paid. A plan completion omits all of them.
 */
export const MockWebhookEventSchema = registry.register(
  'MockWebhookEventRequest',
  z
    .object({
      type: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
      session_id: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
      plan_id: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
      user_id: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
      org_id: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
      kind: z.enum(['pool', 'pool_quantity', 'pool_tier', 'plan_change']).optional(),
      quantity: z
        .number({ error: ValidationErrorCode.NUMBER })
        .int({ error: ValidationErrorCode.INTEGER })
        .positive({ error: ValidationErrorCode.POSITIVE_NUMBER })
        .optional(),
      pool_id: z.uuid({ error: ValidationErrorCode.UUID_INVALID }).optional(),
      target_quantity: z
        .number({ error: ValidationErrorCode.NUMBER })
        .int({ error: ValidationErrorCode.INTEGER })
        .positive({ error: ValidationErrorCode.POSITIVE_NUMBER })
        .optional(),
      from_plan_id: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }).optional(),
      amount: z
        .number({ error: ValidationErrorCode.NUMBER })
        .int({ error: ValidationErrorCode.INTEGER })
        .min(0, { error: ValidationErrorCode.TOO_SMALL })
        .optional(),
    })
    .refine((data) => data.kind !== 'pool' || data.quantity !== undefined, {
      error: ValidationErrorCode.REQUIRED,
      path: ['quantity'],
    })
    .refine(
      (data) =>
        data.kind !== 'pool_quantity' ||
        (data.pool_id !== undefined && data.target_quantity !== undefined),
      { error: ValidationErrorCode.REQUIRED, path: ['target_quantity'] },
    )
    .refine(
      (data) =>
        data.kind !== 'pool_tier' ||
        (data.pool_id !== undefined &&
          data.from_plan_id !== undefined &&
          data.amount !== undefined),
      { error: ValidationErrorCode.REQUIRED, path: ['pool_id'] },
    )
    .refine((data) => data.kind !== 'plan_change' || data.from_plan_id !== undefined, {
      error: ValidationErrorCode.REQUIRED,
      path: ['from_plan_id'],
    })
    .refine((data) => data.kind !== 'plan_change' || data.amount !== undefined, {
      error: ValidationErrorCode.REQUIRED,
      path: ['amount'],
    }),
);
