import { accountTypeController } from '@studiq/server/controllers/account-type.controller';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withSession } from '@studiq/server/lib/with-auth';
import type { NextRequest } from 'next/server';

export async function POST(req: NextRequest) {
  return withSession(req, async () => {
    const body: unknown = await req.json();
    return toNextResponse(await accountTypeController.setAccountType(body));
  });
}
