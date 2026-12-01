import type { BillingCycle, PaymentOwner } from '@studiq/server/lib/payment/payment-gateway';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Service-role persistence used by the checkout path (#662 phase 2A).
 *
 * Everything here is provider/config data that must never reach the client:
 * Stripe customer ids, the price map and the subscription mirror. Reads never
 * trust a request body — the owner is always the one resolved by
 * `BillingService`.
 */
export interface CatalogPlan {
  key: string;
  name: string;
  priceMonthly: number;
  currency: string;
  isActive: boolean;
  scope: string;
  sortOrder: number;
  /** `public` or `unlisted` (B3); the CHECK constraint is the type boundary. */
  visibility: string;
  /** `stripe`, `invoice` or `none` (B3); only `stripe` is self-serve. */
  billingMode: string;
  /** Where the plan is sold (#1511): `individual`, `seat_pool`, or both. */
  salesChannels: string[];
}

export interface CustomerMapping {
  stripeCustomerId: string;
}

export interface CustomerDetails {
  email: string;
  name: string;
}

export interface ListedPrice {
  planKey: string;
  stripePriceId: string;
  currency: string;
  unitAmount: number;
  interval: string;
  active: boolean;
}

export interface ActiveSubscription {
  stripeSubscriptionId: string;
  status: string;
  planKey: string;
  currentPeriodEnd: string | null;
  /** The subscription is scheduled to cancel at `currentPeriodEnd`. */
  cancelAtPeriodEnd: boolean;
  /** Display-only marker for a scheduled phase or an upgrade awaiting payment. */
  pendingPlanKey: string | null;
}

/** Minimal plan shape needed to validate a mapped Price. */
export interface PlanPricing {
  key: string;
  priceMonthly: number;
  currency: string;
}

export type PriceValidationError =
  'missing' | 'inactive' | 'plan' | 'currency' | 'amount' | 'interval';

/**
 * Fails closed unless the mapped Price still charges exactly the catalog
 * amount in the catalog currency, monthly. A Dashboard edit or a stale row must
 * never create a session with a different amount (#662 §9.3).
 */
export function validateListedPrice(
  plan: PlanPricing,
  price: ListedPrice | null,
): PriceValidationError | null {
  if (!price) return 'missing';
  if (!price.active) return 'inactive';
  if (price.planKey !== plan.key) return 'plan';
  if (price.currency.toUpperCase() !== plan.currency.toUpperCase()) return 'currency';
  if (price.unitAmount !== plan.priceMonthly) return 'amount';
  if (price.interval !== 'month') return 'interval';
  return null;
}

export interface StripeBillingRepository {
  getPlan(planKey: string): Promise<ServiceResult<CatalogPlan | null>>;
  /**
   * Whether the plan is pinned to the organization through `plan_assignments`
   * (B3). An unlisted plan is refused for every other organization.
   */
  planIsAssignedToOrg(planKey: string, orgId: string): Promise<ServiceResult<boolean>>;
  /**
   * `org.billing.manage` in `orgId` for `userId`, read through the
   * `has_permission` definer RPC on the admin client — a permission check,
   * never a role-name one.
   */
  canManageBilling(orgId: string, userId: string): Promise<ServiceResult<boolean>>;
  findCustomer(
    owner: PaymentOwner,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerMapping | null>>;
  insertCustomer(
    owner: PaymentOwner,
    stripeCustomerId: string,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerMapping>>;
  getCustomerDetails(owner: PaymentOwner): Promise<ServiceResult<CustomerDetails>>;
  findPriceById(priceId: string, livemode: boolean): Promise<ServiceResult<ListedPrice | null>>;
  findListedPrice(
    planKey: string,
    billingCycle: BillingCycle,
    livemode: boolean,
  ): Promise<ServiceResult<ListedPrice | null>>;
  findActiveSubscription(
    owner: PaymentOwner,
    livemode: boolean,
  ): Promise<ServiceResult<ActiveSubscription | null>>;
  /**
   * A subscription that still pays for this tier's seats (#1511 §4.1). The
   * answer is the mirror, not the pool row: a cancelled pool keeps its row as
   * history and must be buyable again. `active`, `trialing` and `past_due` are
   * the statuses that entitle seats, so only they block a new checkout.
   */
  hasLiveSeatPool(
    orgId: string,
    planKey: string,
    livemode: boolean,
  ): Promise<ServiceResult<boolean>>;
  /**
   * Whether a live pool has a scheduled tier move to this key (#1511 PR5). A
   * purchase of that tier would put a second pool row on it, and the boundary
   * rekey would collide on `(organization_id, plan_key)`, so the checkout is
   * refused while the move is pending.
   */
  hasPendingSeatPoolTier(
    orgId: string,
    planKey: string,
    livemode: boolean,
  ): Promise<ServiceResult<boolean>>;
  /**
   * The organization's pool row for one tier, including its assigned count. The
   * row survives a cancellation as history, so a re-buy must read the
   * assignments before the webhook overwrites `total`.
   */
  getSeatPool(
    orgId: string,
    planKey: string,
  ): Promise<ServiceResult<{ id: string; assigned: number; total: number } | null>>;
  /** Display-only schedule marker; the webhook still owns the plan write. */
  setPendingPlan(
    stripeSubscriptionId: string,
    planKey: string | null,
  ): Promise<ServiceResult<void>>;
  /**
   * Clear the marker only while it still equals the value observed before the
   * release, so a concurrent plan change is not silently discarded.
   */
  clearPendingPlanIfApplied(
    stripeSubscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>>;
}

const ACTIVE_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'];

const ACTIVE_SUBSCRIPTION_COLUMNS =
  'stripe_subscription_id, status, plan_key, current_period_end, cancel_at_period_end, pending_plan_key';

function mapPrice(row: {
  plan_key: string;
  stripe_price_id: string;
  currency: string;
  unit_amount: number;
  interval: string;
  active: boolean;
}): ListedPrice {
  return {
    planKey: row.plan_key,
    stripePriceId: row.stripe_price_id,
    currency: row.currency,
    unitAmount: row.unit_amount,
    interval: row.interval,
    active: row.active,
  };
}

type CatalogPlanRow = Pick<
  Database['public']['Tables']['subscription_plans']['Row'],
  | 'key'
  | 'name'
  | 'price_monthly'
  | 'currency'
  | 'is_active'
  | 'scope'
  | 'sort_order'
  | 'visibility'
  | 'billing_mode'
  | 'sales_channels'
>;

function mapCatalogPlan(row: CatalogPlanRow): CatalogPlan {
  return {
    key: row.key,
    name: row.name,
    priceMonthly: row.price_monthly ?? 0,
    currency: row.currency,
    isActive: row.is_active ?? true,
    scope: row.scope,
    sortOrder: row.sort_order ?? 0,
    visibility: row.visibility,
    billingMode: row.billing_mode,
    salesChannels: row.sales_channels,
  };
}

/**
 * The checkout path validates a plan and the webhook grants entitlements from
 * the same catalog row. One reader keeps both ends on one row→plan mapping.
 */
export async function readCatalogPlan(
  createAdminClient: () => SupabaseClient<Database>,
  planKey: string,
): Promise<ServiceResult<CatalogPlan | null>> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('subscription_plans')
    .select(
      'key, name, price_monthly, currency, is_active, scope, sort_order, visibility, billing_mode, sales_channels',
    )
    .eq('key', planKey)
    .maybeSingle();

  if (error) return toDbFailure(error);
  if (!data) return success(null);

  return success(mapCatalogPlan(data));
}

/**
 * Clear a display-only pending marker while it still equals the plan it
 * described. Both billing repositories need the same conditional write, and a
 * second copy would let the two drift on the marker rule.
 */
export async function clearSubscriptionPendingPlan(
  createAdminClient: () => SupabaseClient<Database>,
  stripeSubscriptionId: string,
  planKey: string,
): Promise<ServiceResult<void>> {
  const supabase = createAdminClient();
  const { error } = await supabase
    .from('billing_subscriptions')
    .update({ pending_plan_key: null })
    .eq('stripe_subscription_id', stripeSubscriptionId)
    .eq('pending_plan_key', planKey);

  if (error) return toDbFailure(error);
  return success(undefined);
}

/**
 * Write a display-only pending plan marker. Both billing repositories share the
 * write; a missing mirror row is a fault, because a marker on no subscription
 * would describe a change nothing bills.
 */
export async function setSubscriptionPendingPlan(
  createAdminClient: () => SupabaseClient<Database>,
  stripeSubscriptionId: string,
  planKey: string | null,
): Promise<ServiceResult<void>> {
  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from('billing_subscriptions')
    .update({ pending_plan_key: planKey })
    .eq('stripe_subscription_id', stripeSubscriptionId)
    .select('id');

  if (error) return toDbFailure(error);
  if (dbRows(data).length === 0) return failure('NOT_FOUND');
  return success(undefined);
}

export class SupabaseStripeBillingRepository implements StripeBillingRepository {
  constructor(
    private readonly createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async getPlan(planKey: string): Promise<ServiceResult<CatalogPlan | null>> {
    return readCatalogPlan(this.createAdminClient, planKey);
  }

  async planIsAssignedToOrg(planKey: string, orgId: string): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('plan_assignments')
      .select('plan_key')
      .eq('plan_key', planKey)
      .eq('organization_id', orgId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data !== null);
  }

  async canManageBilling(orgId: string, userId: string): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase.rpc('has_permission', {
      p_actor: userId,
      p_organization_id: orgId,
      p_permission: 'org.billing.manage',
    });

    if (error) return toDbFailure(error);
    return success(data);
  }

  async findCustomer(
    owner: PaymentOwner,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerMapping | null>> {
    const supabase = this.createAdminClient();
    const base = supabase
      .from('billing_customers')
      .select('stripe_customer_id')
      .eq('livemode', livemode);

    const { data, error } = await (
      owner.type === 'user'
        ? base.eq('user_id', owner.userId)
        : base.eq('organization_id', owner.orgId)
    ).maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return success(null);

    return success({ stripeCustomerId: data.stripe_customer_id });
  }

  async insertCustomer(
    owner: PaymentOwner,
    stripeCustomerId: string,
    livemode: boolean,
  ): Promise<ServiceResult<CustomerMapping>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('billing_customers')
      .insert({
        user_id: owner.type === 'user' ? owner.userId : null,
        organization_id: owner.type === 'org' ? owner.orgId : null,
        stripe_customer_id: stripeCustomerId,
        livemode,
      })
      .select('stripe_customer_id')
      .single();

    if (error) {
      // Two concurrent checkouts can both create a Stripe customer. The unique
      // index resolves the race: keep the first mapping instead of failing the
      // second request.
      if (error.code === '23505') {
        const existing = await this.findCustomer(owner, livemode);
        if (existing.success && existing.data) return success(existing.data);
      }
      return toDbFailure(error);
    }

    return success({ stripeCustomerId: data.stripe_customer_id });
  }

  async getCustomerDetails(owner: PaymentOwner): Promise<ServiceResult<CustomerDetails>> {
    const supabase = this.createAdminClient();

    if (owner.type === 'user') {
      const { data, error } = await supabase
        .from('profiles')
        .select('email, full_name')
        .eq('id', owner.userId)
        .maybeSingle();

      if (error) return toDbFailure(error);
      if (!data?.email) return failure('NOT_FOUND');

      return success({
        email: data.email,
        name: data.full_name?.trim() || data.email,
      });
    }

    const [orgResult, purchaserResult] = await Promise.all([
      supabase.from('organizations').select('name').eq('id', owner.orgId).maybeSingle(),
      supabase.from('profiles').select('email').eq('id', owner.userId).maybeSingle(),
    ]);

    if (orgResult.error) return toDbFailure(orgResult.error);
    if (purchaserResult.error) return toDbFailure(purchaserResult.error);
    if (!orgResult.data || !purchaserResult.data?.email) return failure('NOT_FOUND');

    return success({
      email: purchaserResult.data.email,
      name: orgResult.data.name,
    });
  }

  async findPriceById(
    priceId: string,
    livemode: boolean,
  ): Promise<ServiceResult<ListedPrice | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('stripe_prices')
      .select('plan_key, stripe_price_id, currency, unit_amount, interval, active')
      .eq('stripe_price_id', priceId)
      .eq('livemode', livemode)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ? mapPrice(data) : null);
  }

  async findListedPrice(
    planKey: string,
    billingCycle: BillingCycle,
    livemode: boolean,
  ): Promise<ServiceResult<ListedPrice | null>> {
    const supabase = this.createAdminClient();
    const { data, error } = await supabase
      .from('stripe_prices')
      .select('plan_key, stripe_price_id, currency, unit_amount, interval, active')
      .eq('plan_key', planKey)
      .eq('billing_cycle', billingCycle)
      .eq('livemode', livemode)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ? mapPrice(data) : null);
  }

  async findActiveSubscription(
    owner: PaymentOwner,
    livemode: boolean,
  ): Promise<ServiceResult<ActiveSubscription | null>> {
    const supabase = this.createAdminClient();
    const base = supabase
      .from('billing_subscriptions')
      .select(ACTIVE_SUBSCRIPTION_COLUMNS)
      .eq('livemode', livemode)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
      // The organization plan read must never be satisfied by a licence pool
      // row; a pool has its own subscription and licence_pool_id (#1511 §4.2).
      .is('licence_pool_id', null);

    const { data, error } = await (
      owner.type === 'user'
        ? base.eq('user_id', owner.userId)
        : base.eq('organization_id', owner.orgId)
    ).maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return success(null);

    return success({
      stripeSubscriptionId: data.stripe_subscription_id,
      status: data.status,
      planKey: data.plan_key,
      currentPeriodEnd: data.current_period_end,
      cancelAtPeriodEnd: data.cancel_at_period_end,
      pendingPlanKey: data.pending_plan_key,
    });
  }

  async hasLiveSeatPool(
    orgId: string,
    planKey: string,
    livemode: boolean,
  ): Promise<ServiceResult<boolean>> {
    return this.hasPoolMirror(orgId, 'plan_key', planKey, livemode);
  }

  async hasPendingSeatPoolTier(
    orgId: string,
    planKey: string,
    livemode: boolean,
  ): Promise<ServiceResult<boolean>> {
    return this.hasPoolMirror(orgId, 'pending_plan_key', planKey, livemode);
  }

  /**
   * Whether a live pool subscription matches `column = planKey` (#1511 PR3,
   * PR5): the tier it bills, or the tier a scheduled move will bill.
   */
  private async hasPoolMirror(
    orgId: string,
    column: 'plan_key' | 'pending_plan_key',
    planKey: string,
    livemode: boolean,
  ): Promise<ServiceResult<boolean>> {
    const supabase = this.createAdminClient();

    const { data, error } = await supabase
      .from('billing_subscriptions')
      .select('id')
      .eq('organization_id', orgId)
      .eq(column, planKey)
      .eq('livemode', livemode)
      .in('status', ACTIVE_SUBSCRIPTION_STATUSES)
      .not('licence_pool_id', 'is', null)
      .maybeSingle();
    if (error) return toDbFailure(error);

    return success(data !== null);
  }

  async getSeatPool(
    orgId: string,
    planKey: string,
  ): Promise<ServiceResult<{ id: string; assigned: number; total: number } | null>> {
    const supabase = this.createAdminClient();

    const { data, error } = await supabase
      .from('org_seat_pools')
      .select('id, assigned, total')
      .eq('organization_id', orgId)
      .eq('plan_key', planKey)
      .maybeSingle();
    if (error) return toDbFailure(error);

    return success(data ? { id: data.id, assigned: data.assigned, total: data.total } : null);
  }

  async clearPendingPlanIfApplied(
    stripeSubscriptionId: string,
    planKey: string,
  ): Promise<ServiceResult<void>> {
    return clearSubscriptionPendingPlan(this.createAdminClient, stripeSubscriptionId, planKey);
  }

  async setPendingPlan(
    stripeSubscriptionId: string,
    planKey: string | null,
  ): Promise<ServiceResult<void>> {
    return setSubscriptionPendingPlan(this.createAdminClient, stripeSubscriptionId, planKey);
  }
}

export const stripeBillingRepository = new SupabaseStripeBillingRepository();
