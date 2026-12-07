import { orgController } from '@studiq/server/controllers/org.controller';
import {
  clearActiveOrgCookie,
  clearPersonalScopeCookie,
  setActiveOrgCookie,
  setPersonalScopeCookie,
} from '@studiq/server/lib/active-org-cookie';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { withAuth } from '@studiq/server/lib/with-auth';
import type { NextRequest, NextResponse } from 'next/server';
import { readStringField } from '@/lib/unknown-value';

/**
 * Both switch answers carry both fields, so the cookie pair follows `scope`
 * alone: personal clears the tenant and records the choice; an org does the
 * reverse. Three callers post here, so the pair is written in one place.
 */
function applyScopeCookies(data: unknown, res: NextResponse): NextResponse {
  if (readStringField(data, 'scope') === 'personal') {
    return setPersonalScopeCookie(clearActiveOrgCookie(res));
  }
  const orgId = readStringField(data, 'orgId');
  return orgId ? clearPersonalScopeCookie(setActiveOrgCookie(res, orgId)) : res;
}

export async function POST(req: NextRequest) {
  return withAuth(req, async (ctx) => {
    const result = await orgController.switchOrg(ctx, await req.json());
    if (!result.success || !result.data) return toNextResponse(result);
    return applyScopeCookies(result.data, toNextResponse(result));
  });
}
