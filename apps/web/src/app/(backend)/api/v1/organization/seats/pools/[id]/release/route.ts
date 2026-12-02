import { seatController } from '@studiq/server/controllers/seat.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

type Params = { id: string };

/**
 * Detach a pending pool schedule (#1511 PR4/PR5): "Keep the current seats" or
 * "Keep the current tier". The provider schedule is released; the pool row was
 * never moved, so it is not written here.
 */
export const POST = authedRouteWithParams<Params, [string]>(
  ({ params }) => [params.id],
  (ctx, id) => seatController.releasePoolSchedule(ctx, id),
);
