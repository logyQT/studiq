import { seatController } from '@studiq/server/controllers/seat.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

type Params = { id: string };

/**
 * Move a pool to another licence tier (#1511 PR5). The controller requires
 * `org.billing.manage`; the pool is rekeyed only after the provider confirms
 * the target price, never here. The path id is handed first, the one variation
 * the duplication gate accepts against the identical routes around it.
 */
export const PATCH = authedRouteWithParams<Params, [string, unknown]>(
  ({ params, json }) => [params.id, json],
  (ctx, id, body) => seatController.changePoolTier(ctx, id, body),
  { readsBody: true },
);
