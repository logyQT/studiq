import { AccountType, type RequestContext } from '@studiq/authz';
import { MockPaymentGateway } from '@studiq/server/lib/payment/mock-payment.gateway';
import { seatPoolQuantityRepository } from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import { STRIPE_API_VERSION } from '@studiq/server/lib/payment/stripe-client';
import { success } from '@studiq/server/lib/service-result';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { mockStripeService } from '@studiq/server/services/mock-stripe.service';
import { SeatService } from '@studiq/server/services/seat.service';
import { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asJson } from '#test/helpers/json';
import {
  before,
  createTestUser,
  type BeforeResult,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';

/**
 * #1511 PR5 — a seat pool moves to another licence tier.
 *
 * The move rekeys the pool row and its provider mirror; it never creates a
 * second row and never changes the paid count or the assignments. The local
 * write is the fenced `apply_seat_pool_tier`; the tier the webhook derives from
 * the live price is what moves a scheduled decrease at its boundary.
 */
describe('seat pool tier move (#1511 PR5)', () => {
  let fixture!: BeforeResult;
  let orgId!: string;
  let adminRoleId!: string;
  let memberRoleId!: string;
  let member: TestUserFixture | undefined;
  let service!: SupabaseClient<Database>;
  let poolId!: string;
  let subscriptionId!: string;
  let customerId!: string;
  let mockSeatService: SeatService;

  function ctxFor(userId: string): RequestContext {
    return {
      traceId: 'seat-pool-tier',
      userId,
      accountType: AccountType.MANAGER,
      orgRoleId: adminRoleId,
      activeOrgId: orgId,
      url: '/api/v1/organization/seats/pools',
      method: 'PATCH',
      groupIds: [],
      permissionScopes: {},
    };
  }

  beforeAll(async () => {
    fixture = await before({ role: 'manager', org: true });
    orgId = fixture.orgId!;
    service = createServiceClient();

    const adminRole = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'admin')
      .single();
    if (adminRole.error) throw new Error(`admin role missing: ${adminRole.error.message}`);
    adminRoleId = adminRole.data.id;

    const memberRole = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (memberRole.error) throw new Error(`member role missing: ${memberRole.error.message}`);
    memberRoleId = memberRole.data.id;

    member = await createTestUser({ role: 'student' });
    await seedOrgMembership({ organizationId: orgId, userId: member.id, orgRoleId: memberRoleId });

    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 3 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);
    poolId = pool.data.id;

    const assigned = await service
      .from('org_seat_assignments')
      .insert({ organization_id: orgId, pool_id: poolId, user_id: member.id });
    if (assigned.error) throw new Error(`seat assignment failed: ${assigned.error.message}`);

    const customer = await service
      .from('billing_customers')
      .insert({
        organization_id: orgId,
        stripe_customer_id: `cus_tier_${crypto.randomUUID()}`,
        livemode: false,
      })
      .select('id')
      .single();
    if (customer.error) throw new Error(`customer create failed: ${customer.error.message}`);
    customerId = customer.data.id;

    subscriptionId = `sub_tier_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscriptionId,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_lite',
      price_id: 'mock_price_ai_lite',
      status: 'active',
      livemode: false,
      licence_pool_id: poolId,
      quantity: 3,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    mockSeatService = new SeatService(
      () => Promise.resolve(service),
      () => new MockPaymentGateway(mockStripeService, () => 'https://studiq.test'),
    );
  });

  afterAll(async () => {
    if (orgId) {
      await service.from('billing_subscriptions').delete().eq('organization_id', orgId);
      await service.from('billing_customers').delete().eq('organization_id', orgId);
      await cleanupOrganizationDeep(orgId);
    }
    if (member) await service.auth.admin.deleteUser(member.id).catch(() => {});
  });

  it('writes nothing when the paid count differs from the pool total', async () => {
    const applied = await seatPoolQuantityRepository.applySeatPoolTier({
      poolId,
      subscriptionId,
      expectedGeneration: 1,
      targetPlanKey: 'ai_pro',
      targetPriceId: 'mock_price_ai_pro',
      total: 2,
    });
    expect(applied).toEqual(success('quantity_mismatch'));

    // A tier move never changes the paid count: neither row moves.
    const pool = await service
      .from('org_seat_pools')
      .select('plan_key, total')
      .eq('id', poolId)
      .single();
    expect(pool.data).toEqual({ plan_key: 'ai_lite', total: 3 });

    const mirror = await service
      .from('billing_subscriptions')
      .select('plan_key, price_id, snapshot_generation')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(mirror.data).toEqual({
      plan_key: 'ai_lite',
      price_id: 'mock_price_ai_lite',
      snapshot_generation: 1,
    });
  });

  it('moves the pool through the mock checkout, rekeys both rows and keeps the seats', async () => {
    if (!member) throw new Error('setup did not create the seated member');

    const preview = await mockSeatService.previewPoolTier(ctxFor(fixture.user.id), poolId, {
      planKey: 'ai_pro',
    });
    expect(preview).toMatchObject({
      success: true,
      data: {
        direction: 'upgrade',
        currentPlanKey: 'ai_lite',
        targetPlanKey: 'ai_pro',
        // (3999 - 1999) × 3 seats
        amountDue: 6000,
        targetQuantity: 3,
      },
    });

    const started = await mockSeatService.changePoolTier(ctxFor(fixture.user.id), poolId, {
      planKey: 'ai_pro',
    });
    expect(started).toMatchObject({ success: true, data: { status: 'payment_required' } });
    if (!started.success) return;
    expect(started.data.checkoutUrl).toContain('/checkout?kind=pool_tier');
    expect(started.data.checkoutUrl).toContain('amount=6000');

    // Nothing moves before the payment lands.
    const beforePayment = await service
      .from('org_seat_pools')
      .select('plan_key, total, assigned')
      .eq('id', poolId)
      .single();
    expect(beforePayment.data).toEqual({ plan_key: 'ai_lite', total: 3, assigned: 1 });

    const completed = await mockStripeService.handleWebhook(
      {
        type: 'checkout.session.completed',
        session_id: started.data.sessionId ?? 'session',
        plan_id: 'ai_pro',
        org_id: orgId,
        kind: 'pool_tier',
        pool_id: poolId,
        from_plan_id: 'ai_lite',
        amount: 6000,
      },
      AccountType.MANAGER,
      fixture.user.id,
    );
    expect(completed).toEqual(success(undefined));

    const pool = await service
      .from('org_seat_pools')
      .select('plan_key, total, assigned')
      .eq('id', poolId)
      .single();
    // The same row moved: one pool per organization, same paid count and seat.
    expect(pool.data).toEqual({ plan_key: 'ai_pro', total: 3, assigned: 1 });

    const mirror = await service
      .from('billing_subscriptions')
      .select('plan_key, price_id, quantity, snapshot_generation')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(mirror.data).toEqual({
      plan_key: 'ai_pro',
      price_id: 'mock_price_ai_pro',
      quantity: 3,
      snapshot_generation: 2,
    });

    // The seated member resolves the target tier's daily quota.
    const resolver = new EntitlementResolver(() => Promise.resolve(service));
    const resolved = await resolver.resolveEntitlements(ctxFor(member.id));
    expect(resolved.limits.max_ai_tokens_per_month).toBe(9_000_000);

    // A replay is a no-op: the fence moved and the row is already the target.
    const replay = await mockStripeService.handleWebhook(
      {
        type: 'checkout.session.completed',
        session_id: started.data.sessionId ?? 'session',
        plan_id: 'ai_pro',
        org_id: orgId,
        kind: 'pool_tier',
        pool_id: poolId,
        from_plan_id: 'ai_lite',
        amount: 6000,
      },
      AccountType.MANAGER,
      fixture.user.id,
    );
    expect(replay).toEqual(success(undefined));
    const afterReplay = await service
      .from('org_seat_pools')
      .select('plan_key, total, assigned')
      .eq('id', poolId)
      .single();
    expect(afterReplay.data).toEqual({ plan_key: 'ai_pro', total: 3, assigned: 1 });
  });

  it('writes nothing when the mirror generation fence is lost', async () => {
    const applied = await seatPoolQuantityRepository.applySeatPoolTier({
      poolId,
      subscriptionId,
      expectedGeneration: 1,
      targetPlanKey: 'ai_max',
      targetPriceId: 'mock_price_ai_max',
      total: 3,
    });
    expect(applied).toEqual(success('stale'));

    const pool = await service
      .from('org_seat_pools')
      .select('plan_key, total')
      .eq('id', poolId)
      .single();
    expect(pool.data).toEqual({ plan_key: 'ai_pro', total: 3 });

    const mirror = await service
      .from('billing_subscriptions')
      .select('plan_key, price_id, snapshot_generation')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(mirror.data).toEqual({
      plan_key: 'ai_pro',
      price_id: 'mock_price_ai_pro',
      snapshot_generation: 2,
    });
  });

  it('writes nothing when another pool already holds the target tier', async () => {
    const taken = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_max', total: 2 })
      .select('id')
      .single();
    if (taken.error) throw new Error(`pool create failed: ${taken.error.message}`);

    const applied = await seatPoolQuantityRepository.applySeatPoolTier({
      poolId,
      subscriptionId,
      expectedGeneration: 2,
      targetPlanKey: 'ai_max',
      targetPriceId: 'mock_price_ai_max',
      total: 3,
    });
    expect(applied).toEqual(success('taken'));

    const pool = await service.from('org_seat_pools').select('plan_key').eq('id', poolId).single();
    expect(pool.data?.plan_key).toBe('ai_pro');
    const mirror = await service
      .from('billing_subscriptions')
      .select('plan_key, snapshot_generation')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(mirror.data).toEqual({ plan_key: 'ai_pro', snapshot_generation: 2 });
  });

  it('refuses the tier function to a signed-in client', async () => {
    const session = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const signIn = await session.auth.signInWithPassword({
      email: fixture.user.email,
      password: fixture.user.password ?? 'Seed4Test!',
    });
    if (signIn.error) throw new Error(`signIn failed: ${signIn.error.message}`);

    const applied = await session.rpc('apply_seat_pool_tier', {
      p_pool_id: crypto.randomUUID(),
      p_subscription_id: 'sub_client',
      p_expected_generation: 0,
      p_target_plan_key: 'ai_pro',
      p_target_price_id: 'price_client',
      p_total: 1,
    });
    expect(applied.error?.code).toBe('42501');
  });

  it('rekeys the pool when the webhook derives a different tier from the live price', async () => {
    const other = await seedOrganization(`Tier sync ${crypto.randomUUID()}`);
    const otherOrgId = other.org.id;

    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: otherOrgId, plan_key: 'ai_lite', total: 2 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);

    const customer = await service
      .from('billing_customers')
      .insert({
        organization_id: otherOrgId,
        stripe_customer_id: `cus_sync_${crypto.randomUUID()}`,
        livemode: false,
      })
      .select('id, stripe_customer_id')
      .single();
    if (customer.error) throw new Error(`customer create failed: ${customer.error.message}`);

    const syncSubscriptionId = `sub_sync_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: syncSubscriptionId,
      billing_customer_id: customer.data.id,
      organization_id: otherOrgId,
      plan_key: 'ai_lite',
      price_id: 'price_sync_lite',
      status: 'active',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    // The tier the provider bills after the scheduled phase. A live mapping is
    // what the sync resolves the pool key from.
    const price = await service.from('stripe_prices').insert({
      plan_key: 'ai_pro',
      stripe_price_id: 'price_sync_pro',
      billing_cycle: 'monthly',
      currency: 'PLN',
      unit_amount: 3999,
      interval: 'month',
      livemode: false,
      active: true,
    });
    if (price.error) throw new Error(`price create failed: ${price.error.message}`);

    const moved = asJson<Record<string, unknown>>({
      id: syncSubscriptionId,
      object: 'subscription',
      customer: customer.data.stripe_customer_id,
      status: 'active',
      metadata: {},
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: null,
      livemode: false,
      items: {
        data: [
          {
            id: 'si_sync',
            quantity: 2,
            price: { id: 'price_sync_pro' },
            current_period_start: 1_800_000_000,
            current_period_end: 1_802_592_000,
          },
        ],
      },
    });

    const client = asJson<StripeClient>({
      webhooks: { constructEvent: vi.fn() },
      subscriptions: { retrieve: vi.fn().mockResolvedValue(moved) },
      customers: { create: vi.fn() },
      invoices: {
        retrieve: vi
          .fn()
          .mockResolvedValue(asJson({ hosted_invoice_url: null, invoice_pdf: null })),
      },
      prices: { retrieve: vi.fn().mockResolvedValue(asJson({ metadata: {} })) },
    });

    const event = asJson({
      id: `evt_tier_sync_${crypto.randomUUID()}`,
      object: 'event',
      api_version: STRIPE_API_VERSION,
      created: 1_800_000_100,
      livemode: false,
      type: 'customer.subscription.updated',
      data: { object: moved },
    });
    vi.mocked(client.webhooks.constructEvent).mockReturnValue(event);

    const webhooks = new StripeWebhookService({
      client,
      webhookSecret: 'whsec_test',
      livemode: false,
      now: () => new Date('2027-01-01T00:00:00.000Z'),
    });
    const handled = await webhooks.handle('{"raw":"body"}', 't=1,v1=signature');
    expect(handled).toMatchObject({ success: true });

    const rekeyed = await service
      .from('org_seat_pools')
      .select('plan_key, total, assigned')
      .eq('id', pool.data.id)
      .single();
    expect(rekeyed.data).toEqual({ plan_key: 'ai_pro', total: 2, assigned: 0 });

    const rekeyedMirror = await service
      .from('billing_subscriptions')
      .select('plan_key, price_id')
      .eq('stripe_subscription_id', syncSubscriptionId)
      .single();
    expect(rekeyedMirror.data).toEqual({ plan_key: 'ai_pro', price_id: 'price_sync_pro' });

    await service.from('stripe_prices').delete().eq('stripe_price_id', 'price_sync_pro');
    await service.from('billing_subscriptions').delete().eq('organization_id', otherOrgId);
    await service.from('billing_customers').delete().eq('organization_id', otherOrgId);
    await cleanupOrganizationDeep(otherOrgId);
  });
});
