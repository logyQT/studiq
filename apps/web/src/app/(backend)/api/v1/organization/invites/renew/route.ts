import { invitationController } from '@studiq/server/controllers/invitation.controller';
import { authedRoute } from '@studiq/server/lib/route-handler';

export const POST = authedRoute(
  ({ json }) => [json],
  (ctx, body) => invitationController.renewBulk(ctx, body),
  { readsBody: true },
);
