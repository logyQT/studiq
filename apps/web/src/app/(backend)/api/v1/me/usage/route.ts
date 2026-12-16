import { entitlementsController } from '@studiq/server/controllers/entitlements.controller';
import { authedRoute } from '@studiq/server/lib/route-handler';

export const GET = authedRoute(
  () => [],
  (ctx) => entitlementsController.myUsage(ctx),
);
