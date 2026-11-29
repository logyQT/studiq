import { Permission, type RequestContext } from '@studiq/authz';
import { requirePermission } from '@studiq/server/lib/authz';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import {
  ChangePoolQuantitySchema,
  CreateAssignmentSchema,
  CreatePoolSchema,
  StartPoolCheckoutSchema,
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
    // A direct pool write creates a paid pool without a provider charge (mock
    // mode only), so it changes the paid count and needs the billing key as
    // well as the seat key. That makes "only `org.billing.manage` changes the
    // paid count" true under every driver (#1511 PR4).
    await requirePermission(ctx, Permission.ORG_SEAT_MANAGE);
    await requirePermission(ctx, Permission.ORG_BILLING_MANAGE);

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

  /**
   * The read-only amount/date preview of a paid seat-count change. Changing the
   * paid count changes money, so it needs `org.billing.manage`;
   * `org.seat.manage` still reads the pools and assigns seats. The service
   * resolves the pool, the provider row and every guard.
   */
  async previewPoolQuantity(
    ctx: RequestContext,
    poolId: string,
    body: unknown,
  ): Promise<ControllerResponse> {
    return this.quantityChange(ctx, poolId, body, false);
  }

  /** The confirmed seat-count change. The provider moves before the pool does. */
  async changePoolQuantity(
    ctx: RequestContext,
    poolId: string,
    body: unknown,
  ): Promise<ControllerResponse> {
    return this.quantityChange(ctx, poolId, body, true);
  }

  /**
   * The shared body of the preview and the apply: one permission gate, one body
   * schema, one failure mapping. `apply` decides which service call runs, so the
   * two routes cannot drift apart on authority or validation.
   */
  private async quantityChange(
    ctx: RequestContext,
    poolId: string,
    body: unknown,
    apply: boolean,
  ): Promise<ControllerResponse> {
    await requirePermission(ctx, Permission.ORG_BILLING_MANAGE);

    const parsed = ChangePoolQuantitySchema.safeParse(body);
    if (!parsed.success)
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);

    if (apply) {
      const changed = await this.service.changePoolQuantity(ctx, poolId, parsed.data);
      if (isFailure(changed)) return controllerResponse.error(changed.error, changed.details);
      return controllerResponse.success(changed.data);
    }

    const preview = await this.service.previewPoolQuantity(ctx, poolId, parsed.data);
    if (isFailure(preview)) return controllerResponse.error(preview.error, preview.details);
    return controllerResponse.success(preview.data);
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
