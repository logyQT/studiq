import { seatController } from '@studiq/server/controllers/seat.controller';
import { authedRoute } from '@studiq/server/lib/route-handler';

/**
 * Buy seats of one licence tier (#1511 §4.1). The controller requires
 * `org.billing.manage`; the pool write itself happens only after the provider
 * confirms the purchase, never here.
 */
export const POST = authedRoute(
  ({ json }) => [json],
  (ctx, body) => seatController.startPoolCheckout(ctx, body),
  { readsBody: true },
);
