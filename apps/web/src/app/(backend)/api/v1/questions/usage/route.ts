import { questionController } from '@studiq/server/controllers/question.controller';
import { authedRoute } from '@studiq/server/lib/route-handler';

/** A read with a body: a page of ids does not fit a query string. */
export const POST = authedRoute(
  ({ json }) => [json],
  (ctx, body) => questionController.usageOfMany(body, ctx),
  { readsBody: true },
);
