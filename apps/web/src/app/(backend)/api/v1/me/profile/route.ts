import { authController } from '@studiq/server/controllers/auth.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/** The caller's own account name — `profiles.full_name`, the name every roster reads. */
export async function GET(req: NextRequest) {
  return withAuth(req, async (ctx) => toNextResponse(await authController.getProfile(ctx)));
}
