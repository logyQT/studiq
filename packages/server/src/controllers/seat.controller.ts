import { Permission, type RequestContext } from '@studiq/authz';
import { requirePermission } from '@studiq/server/lib/authz';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import {
  CreateAssignmentSchema,
  CreatePoolSchema,
  StartPoolCheckoutSchema,
  UpdatePoolSchema,
} from '@studiq/server/models/seat.model';
import { type BillingService, billingService } from '@studiq/server/services/billing.service';
import { type SeatService, seatService } from '@studiq/server/services/seat.service';
import {
  type SubscriptionPlanService,
  subscriptionPlanService,
} from '@studiq/server/services/subscription-plan.service';

/**
 * The `/manage/seats` surface (ADR-0015 §4.1, §7): one capability,
 * `org.seat.manage`, decided from the context alone. It covers the reads the
 * page renders as well as the writes — the seat plan a resolver reads on every
 * feature check is the table, not these routes, so nothing else needs them.
 */
export class SeatController {
  constructor(
    private service: SeatService,
    private plans: SubscriptionPlanService,
    private billing: Pick<BillingService, 'startPoolCheckout'> = billingService,
  ) {}

  /**
   * The licence tiers and the friendly pool names on `/manage/seats`. The
   * channel, scope and active filters belong to the service, so the picker and
   * `addPool` cannot disagree about what a licence is.
   */
  async listLicencePlans(ctx: RequestContext): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const result = await this.plans.listLicencePlans();
    if (isFailure(result)) return controllerResponse.error(result.error);
    return controllerResponse.success(result.data);
  }

  async listPools(ctx: RequestContext): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const result = await this.service.listPools(ctx);
    if (isFailure(result)) return controllerResponse.error(result.error);
    return controllerResponse.success(result.data);
  }

  async createPool(ctx: RequestContext, body: unknown): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const parsed = CreatePoolSchema.safeParse(body);
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.addPool(ctx, parsed.data);
    if (isFailure(result)) return controllerResponse.error(result.error, result.details);
    return controllerResponse.created(result.data);
  }

  /**
   * Start a paid seat-pool checkout (#1511 §4.1). This is the money action, so
   * it needs `org.billing.manage`; `org.seat.manage` still reads the tiers and
   * assigns seats. The service resolves the plan, the org owner and the
   * duplicate guard.
   */
  async startPoolCheckout(ctx: RequestContext, body: unknown): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_BILLING_MANAGE);

    const parsed = StartPoolCheckoutSchema.safeParse(body);
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.billing.startPoolCheckout(
      ctx,
      parsed.data.planKey,
      parsed.data.quantity,
      parsed.data.locale ?? 'pl',
    );
    if (isFailure(result)) return controllerResponse.error(result.error, result.details);
    return controllerResponse.success(result.data);
  }

  async updatePool(
    ctx: RequestContext,
    poolId: string,
    body: unknown,
  ): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const parsed = UpdatePoolSchema.safeParse(body);
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.updatePool(ctx, poolId, parsed.data);
    if (isFailure(result)) return controllerResponse.error(result.error, result.details);
    return controllerResponse.success(result.data);
  }

  async listAssignments(ctx: RequestContext): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const result = await this.service.listAssignments(ctx);
    if (isFailure(result)) return controllerResponse.error(result.error);
    return controllerResponse.success(result.data);
  }

  async assignSeat(ctx: RequestContext, body: unknown): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const parsed = CreateAssignmentSchema.safeParse(body);
    if (!parsed.success) {
      return {
        success: false,
        statusCode: 422,
        error: 'UNPROCESSABLE_ENTITY',
        details: parsed.error.issues,
      };
    }

    const result = await this.service.assignSeat(ctx, parsed.data);
    if (isFailure(result)) return controllerResponse.error(result.error);
    return controllerResponse.created(result.data);
  }

  async unassignSeat(ctx: RequestContext, assignmentId: string): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);

    const result = await this.service.unassignSeat(ctx, assignmentId);
    if (isFailure(result)) return controllerResponse.error(result.error);
    return controllerResponse.success(undefined);
  }
}
export const seatController = wrapService(
  new SeatController(seatService, subscriptionPlanService),
  'seat.controller',
);
