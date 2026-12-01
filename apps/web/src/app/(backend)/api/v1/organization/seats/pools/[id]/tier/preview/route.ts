import { seatController } from '@studiq/server/controllers/seat.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

/**
 * The read-only preview of a licence-tier move (#1511 PR5). It writes nothing;
 * the controller holds the `org.billing.manage` gate.
 */
export const POST = authedRouteWithParams<{ id: string }, [string, unknown]>(
  (request) => [request.params.id, request.json],
  (ctx, id, body) => seatController.previewPoolTier(ctx, id, body),
  { readsBody: true },
);
