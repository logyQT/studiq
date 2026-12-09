import { setupController } from '@studiq/server/controllers/setup.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/**
 * The shell's bootstrap: the row's persona and `setup_completed_at`.
 *
 * `/me/profile` and `/me/orgs` are `withAuth()`, so an untyped caller cannot use
 * them to decide the first screen; this route is session-only for the same
 * reason the finalize route is. It reads only the caller's own row.
 */
export async function GET(req: NextRequest) {
  return withSession(req, async (ctx) => toNextResponse(await setupController.getState(ctx)));
}
