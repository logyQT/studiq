import { setupController } from '@studiq/server/controllers/setup.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/**
 * `POST /api/v1/setup/events` — the browser's step events (ADR-0016 §4.11).
 * Session-only because the first events fire while the account is untyped. The
 * model is a closed enum and carries no token field, so a log record cannot
 * contain an invitation credential.
 */
export async function POST(req: NextRequest) {
  return withSession(req, async (ctx) => {
    const body: unknown = await req.json();
    return toNextResponse(await setupController.recordEvent(ctx, body));
  });
}
