import type { SessionContext } from '@studiq/authz';
import { setupController } from '@studiq/server/controllers/setup.controller';
import { readStringField } from '@/lib/unknown-value';
import { respondWithActiveOrg } from '@studiq/server/lib/session-write';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/**
 * The one packet the confirm button sends (ADR-0016 §4.3). Session-only: the
 * first run happens before the caller has a persona claim, which is exactly the
 * state `withAuth()` refuses. The service orders persona → action → marker and
 * the controller refreshes the session once.
 */
async function runFinalize(req: NextRequest, ctx: SessionContext) {
  const body: unknown = await req.json();
  const result = await setupController.finalize(ctx, body);
  const organizationId = result.success
    ? readStringField(result.data, 'organizationId')
    : undefined;

  return respondWithActiveOrg(result, organizationId);
}

export function POST(req: NextRequest) {
  return withSession(req, (ctx) => runFinalize(req, ctx));
}
