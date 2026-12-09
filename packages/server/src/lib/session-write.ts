'use client';

import type { ControllerResponse } from '@studiq/server/lib/controller-response';
import { controllerResponse } from '@studiq/server/lib/controller-response';
import { toNextResponse } from '@studiq/server/lib/http-utils';
import { isFailure, type ServiceResult } from '@studiq/server/lib/service-result';
import { setActiveOrgCookie } from '@studiq/server/lib/active-org-cookie';
import type { NextResponse } from 'next/server';

/**
 * The shared tail of a session-only write that refreshes the session: a failed
 * write is its own code, a failed refresh is `503`, and only then does the
 * response carry the write's data. Both the account-type route and the first-run
 * finalize route use it, so the order cannot drift between them.
 */
export async function withSessionRefresh<T>(
  result: ServiceResult<T>,
  refresh: () => Promise<ServiceResult<null>>,
): Promise<ControllerResponse<T>> {
  if (isFailure(result)) {
    return controllerResponse.error(result.error);
  }

  const refreshed = await refresh();

  if (isFailure(refreshed)) {
    return controllerResponse.error(refreshed.error);
  }

  return controllerResponse.success(result.data);
}

/**
 * A route that creates or joins one space sets the active-org hint on the same
 * response. The hint is only a hint: `withAuth` still proves the membership.
 */
export function respondWithActiveOrg<T>(
  result: ControllerResponse<T>,
  orgId: string | undefined,
): NextResponse {
  const response = toNextResponse(result);
  return orgId ? setActiveOrgCookie(response, orgId) : response;
}
