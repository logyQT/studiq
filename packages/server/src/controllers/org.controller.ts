import { AccountType, type RequestContext } from '@studiq/authz';
import { PERSONAL_SCOPE } from '@studiq/server/lib/active-org-cookie';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { z } from '@studiq/server/lib/zod';
import { type OrgService, orgService } from '@studiq/server/services/org.service';

const SwitchOrgSchema = z.union([
  z.object({ orgId: z.uuid({ error: ValidationErrorCode.INVALID_INPUT }) }),
  z.object({ scope: z.literal(PERSONAL_SCOPE) }),
]);

export class OrgController {
  constructor(private service: OrgService) {}

  async listOrgs(ctx: RequestContext, personalRequested = false): Promise<ControllerResponse> {
    const result = await this.service.listOrgs(ctx, personalRequested);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async switchOrg(ctx: RequestContext, body: unknown): Promise<ControllerResponse> {
    const parsed = SwitchOrgSchema.safeParse(body);
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    if ('scope' in parsed.data) {
      if (ctx.accountType === AccountType.MANAGER) {
        return controllerResponse.error('FORBIDDEN');
      }
      return controllerResponse.success({ scope: 'personal', orgId: null, branding: null });
    }

    const result = await this.service.verifyMembership(ctx.userId, parsed.data.orgId);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    const { organization_id: orgId, org_role_id: orgRoleId } = result.data;
    const branding = await this.service.resolveBranding({
      userId: ctx.userId,
      accountType: ctx.accountType,
      orgId,
      orgRoleId,
      byokEnabled: ctx.byokEnabled ?? false,
    });

    return controllerResponse.success({ scope: 'org', orgId, branding });
  }
}
export const orgController = wrapService(new OrgController(orgService), 'org.controller');
