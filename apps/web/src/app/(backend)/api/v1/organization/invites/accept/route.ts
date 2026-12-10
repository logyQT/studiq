import { invitationController } from '@studiq/server/controllers/invitation.controller';
import { respondWithActiveOrg } from '@studiq/server/lib/session-write';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';
import { readStringField } from '@/lib/unknown-value';

// Session-only, not type-gated (ADR-0016 §4.2): accepting an invitation needs
// the caller's id and nothing else, so an untyped account can join. The service
// performs no permission check, which is why the wider guard is
// permission-neutral.
export async function POST(req: NextRequest) {
  return withSession(req, async (ctx) => {
    const body: unknown = await req.json();
    const result = await invitationController.accept(ctx, body);

    const orgId = result.success ? readStringField(result.data, 'id') : undefined;
    return respondWithActiveOrg(result, orgId);
  });
}
