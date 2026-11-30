import { seatController } from '@studiq/server/controllers/seat.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

type Params = { id: string };

/**
 * The read-only preview of a seat-count change (#1511 §4.1). Same body-first
 * shape as the apply beside it; it writes nothing.
 */
export const POST = authedRouteWithParams<Params, [unknown, string]>(
  ({ params, json }) => [json, params.id],
  (ctx, body, id) => seatController.previewPoolQuantity(ctx, id, body),
  { readsBody: true },
);
