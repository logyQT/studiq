import { isStagingEnv } from '@studiq/server/lib/app-env';
import { withAuth } from '@studiq/server/lib/with-auth';
import { NextResponse, type NextRequest } from 'next/server';

/**
 * Whether this caller may use staging BYOK: the deployment posture AND the
 * account's own server-set flag. `APP_ENV` unset resolves to production, and
 * `app_metadata.ai_byok === true` is the only flag read (the user-writable
 * `user_metadata` never counts). A client that reads `enabled: false` renders
 * no setting and sends no key; the chat route enforces the same pair again.
 */
export async function GET(req: NextRequest) {
  return withAuth(req, (ctx) =>
    Promise.resolve(
      NextResponse.json(
        { success: true, data: { enabled: isStagingEnv() && ctx.byokEnabled === true } },
        { headers: { 'Cache-Control': 'no-store' } },
      ),
    ),
  );
}
