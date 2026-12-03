import { questionController } from '@studiq/server/controllers/question.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

/**
 * A copy of one item in the same bank, to write a variant from (#1357). The body is optional: it
 * can name the label the copy's text starts with, so an empty stream is the same request with the
 * default label. A foreign-organisation, sealed or deleted item answers 404, and a caller who may
 * not read the item's key answers 403.
 */
export const POST = authedRouteWithParams<{ id: string }, [string, unknown]>(
  ({ params: { id }, json: label }) => [id, label],
  (ctx, id, label) => questionController.duplicate(id, label, ctx),
  { readsBody: 'optional' },
);
