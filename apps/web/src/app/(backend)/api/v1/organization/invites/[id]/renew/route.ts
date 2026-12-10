import { invitationController } from '@studiq/server/controllers/invitation.controller';
import { authedRouteWithParams } from '@studiq/server/lib/route-handler';

export const POST = authedRouteWithParams<{ id: string }, [string, unknown]>(
  ({ params, json }) => [params.id, json],
  (ctx, id, body) => invitationController.renew(ctx, id, body),
  // The caller may send no body at all: the locale is optional, so an empty
  // stream is `null` rather than a parse error in front of the controller.
  { readsBody: 'optional' },
);
