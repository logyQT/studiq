import { setupController } from '@studiq/server/controllers/setup.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

/**
 * `POST /api/v1/setup/session/refresh` — the repair for a session older than the
 * account (ADR-0016 §4.3).
 *
 * Session-only: the caller has a persona in the row but not in the token, which
 * is exactly what `withAuth()` refuses. The controller refreshes the session and
 * the response carries the new cookie; the profile is not written.
 */
export async function POST(req: NextRequest) {
  return withSession(req, async () => toNextResponse(await setupController.refreshSession()));
}
