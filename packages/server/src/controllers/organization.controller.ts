import { Permission, type RequestContext } from '@studiq/authz';
import { requirePermission } from '@studiq/server/lib/authz';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { requireEntitlement } from '@studiq/server/lib/entitlements';
import { wrapService } from '@studiq/server/lib/observability';
import { isRecord } from '@studiq/server/lib/record';
import { isFailure } from '@studiq/server/lib/service-result';
import {
  CreateOrganizationSchema,
  OrganizationIdParamsSchema,
  UpdateOrganizationSchema,
} from '@studiq/server/models/organization.model';
import {
  type OrganizationService,
  organizationService,
} from '@studiq/server/services/organization.service';

export class OrganizationController {
  constructor(private service: OrganizationService) {}

  async create(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsedData = CreateOrganizationSchema.safeParse(body);

    if (!parsedData.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsedData.error.issues,
      };
    }

    const result = await this.service.create(ctx, parsedData.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.created(result.data);
  }

  async createAsMember(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsedData = CreateOrganizationSchema.safeParse(body);

    if (!parsedData.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsedData.error.issues,
      };
    }

    const result = await this.service.createAndJoin(ctx, parsedData.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.created(result.data);
  }

  async getAll(): Promise<ControllerResponse> {
    const organizations = await this.service.getAll();

    if (isFailure(organizations)) {
      return controllerResponse.error(organizations.error);
    }

    return controllerResponse.success(organizations.data);
  }

  async getById(id: string): Promise<ControllerResponse> {
    const parsedId = OrganizationIdParamsSchema.safeParse({ id });
    if (!parsedId.success) {
      return {
        success: false,
        statusCode: 400,
        error: 'BAD_REQUEST',
      };
    }

    const organization = await this.service.getById(parsedId.data.id);

    if (isFailure(organization)) {
      return controllerResponse.error(organization.error);
    }

    return controllerResponse.success(organization.data);
  }

  async update(ctx: RequestContext, id: string, body: unknown): Promise<ControllerResponse> {
    // ADR-0015 §7: settings are an `org.*` capability, decided from the context
    // alone. Before the entitlement and the body: a caller without the key is
    // not told which payload would have been refused, and branding is
    // permission AND entitlement (§4.1).
    await requirePermission(ctx, Permission.ORG_SETTINGS_MANAGE);

    // Branding is plan-gated, but a plain org rename is not — only gate the
    // request when it actually carries branding fields. Checked on the raw
    // body (before validation) so a caller without the entitlement fails
    // closed rather than leaking a 422 for a payload the org was never
    // allowed to send.
    const rawBody = isRecord(body) ? body : {};
    if (
      'logoUrl' in rawBody ||
      'brandColor' in rawBody ||
      'brandBackgroundColor' in rawBody ||
      'brandAccentColor' in rawBody ||
      'brandScheme' in rawBody
    ) {
      await requireEntitlement(ctx, 'branding');
    }

    const parsedId = OrganizationIdParamsSchema.safeParse({ id });
    if (!parsedId.success) {
      return {
        success: false,
        statusCode: 400,
        error: 'BAD_REQUEST',
      };
    }

    const parsedData = UpdateOrganizationSchema.safeParse(body);
    if (!parsedData.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsedData.error.issues,
      };
    }

    const result = await this.service.update(parsedId.data.id, parsedData.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error, result.details);
    }

    return controllerResponse.success(result.data);
  }

  async getDetails(id: string): Promise<ControllerResponse> {
    const parsedId = OrganizationIdParamsSchema.safeParse({ id });
    if (!parsedId.success) {
      return {
        success: false,
        statusCode: 400,
        error: 'BAD_REQUEST',
      };
    }

    const detail = await this.service.getByIdWithDetails(parsedId.data.id);

    if (isFailure(detail)) {
      return controllerResponse.error(detail.error);
    }

    return controllerResponse.success(detail.data);
  }

  async delete(ctx: RequestContext, id: string): Promise<ControllerResponse> {
    const parsedId = OrganizationIdParamsSchema.safeParse({ id });
    if (!parsedId.success) {
      return {
        success: false,
        statusCode: 400,
        error: 'BAD_REQUEST',
      };
    }

    const result = await this.service.delete(ctx, parsedId.data.id);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success({ success: true });
  }
}
export const organizationController = wrapService(
  new OrganizationController(organizationService),
  'organization.controller',
);
