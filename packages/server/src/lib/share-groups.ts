import type { RequestContext } from '@studiq/authz';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { groupService } from '@studiq/server/services/group.service';

/** The groups a new item is shared to, or the refusal when the caller may not share there. */
export async function shareGroupIds(
  ctx: RequestContext,
  data: { visibility?: string; groupIds?: string[] },
): Promise<ServiceResult<string[]>> {
  const groupIds = data.visibility === 'group' ? [...new Set(data.groupIds ?? [])] : [];
  if (groupIds.length === 0) return success(groupIds);

  const check = await groupService.canShareContentToGroups(ctx, groupIds, ctx.activeOrgId);
  if (isFailure(check)) return failure(check.error);
  return check.data ? success(groupIds) : failure('FORBIDDEN');
}
