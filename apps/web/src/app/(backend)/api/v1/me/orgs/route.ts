import { orgController } from '@studiq/server/controllers/org.controller';
import { isPersonalScopeSelected } from '@studiq/server/lib/active-org-cookie';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    const personalRequested = isPersonalScopeSelected(req.cookies);
    return toNextResponse(await orgController.listOrgs(ctx, personalRequested));
  });
}
