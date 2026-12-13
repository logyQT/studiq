import { questionController } from '@studiq/server/controllers/question.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

export const GET = authedRouteWithParams<{ id: string }, [string]>(
  ({ params }) => [params.id],
  (ctx, id) => questionController.usage(id, ctx),
);
