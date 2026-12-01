import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';
import { OptionalLocaleSchema } from './locale.model';

/**
 * `org_seat_pools.total` is a Postgres `integer` (int4). Values above this bound make
 * Postgres raise 22003 (`numeric_value_out_of_range`), which surfaces as an opaque 500,
 * so the request has to be rejected as 422 at the boundary instead.
 */
export const MAX_SEAT_POOL_TOTAL = 2_147_483_647;

/** One pool's paid seat count: a positive int4. Shared by create and checkout. */
const SeatPoolQuantitySchema = z
  .number({ error: ValidationErrorCode.NUMBER })
  .int({ error: ValidationErrorCode.INTEGER })
  .positive({ error: ValidationErrorCode.POSITIVE_NUMBER })
  .max(MAX_SEAT_POOL_TOTAL, { error: ValidationErrorCode.TOO_BIG });

export const CreateAssignmentSchema = registry.register(
  'CreateAssignmentRequest',
  z.object({
    userId: z.string().uuid(),
    poolId: z.string().uuid(),
  }),
);
export type CreateAssignmentInput = z.infer<typeof CreateAssignmentSchema>;

export const CreatePoolSchema = registry.register(
  'CreatePoolRequest',
  z.object({
    planKey: z.string().nonempty(),
    quantity: SeatPoolQuantitySchema,
  }),
);
export type CreatePoolInput = z.infer<typeof CreatePoolSchema>;

/**
 * Buy `quantity` seats of one licence tier (#1511 §4.1). `quantity` is the paid
 * seat count; the pool's `total` is written from it by the completion path.
 */
export const StartPoolCheckoutSchema = registry.register(
  'StartPoolCheckoutRequest',
  z.object({
    planKey: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
    quantity: SeatPoolQuantitySchema,
    locale: OptionalLocaleSchema,
  }),
);
export type StartPoolCheckoutInput = z.infer<typeof StartPoolCheckoutSchema>;

/**
 * The paid seat count of one pool (#1511 §4.1). `1` is the floor: reducing a
 * pool to zero seats is a cancellation, which the provider owns, not a
 * right-size. `assigned` is the higher floor and the service checks it.
 *
 * `locale` is the language hosted Checkout renders in; the preview ignores it.
 */
export const ChangePoolQuantitySchema = registry.register(
  'ChangePoolQuantityRequest',
  z.object({
    total: z
      .number({ error: ValidationErrorCode.NUMBER })
      .int({ error: ValidationErrorCode.INTEGER })
      .min(1, { error: ValidationErrorCode.TOO_SMALL })
      .max(MAX_SEAT_POOL_TOTAL, { error: ValidationErrorCode.TOO_BIG }),
    locale: OptionalLocaleSchema,
  }),
);
export type ChangePoolQuantityInput = z.infer<typeof ChangePoolQuantitySchema>;

/**
 * Move one pool to another licence tier (#1511 PR5). The tier is a catalog plan
 * **key**; the amount, the target price and the direction are resolved
 * server-side. The paid seat count is not part of the body: a tier move never
 * changes it.
 *
 * `locale` is the language hosted Checkout renders in; the preview ignores it.
 */
export const ChangePoolTierSchema = registry.register(
  'ChangePoolTierRequest',
  z.object({
    planKey: z.string().nonempty({ error: ValidationErrorCode.REQUIRED }),
    locale: OptionalLocaleSchema,
  }),
);
export type ChangePoolTierInput = z.infer<typeof ChangePoolTierSchema>;
