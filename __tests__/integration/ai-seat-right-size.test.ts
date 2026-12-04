import { AccountType, type RequestContext } from '@studiq/authz';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import { MockPaymentGateway } from '@studiq/server/lib/payment/mock-payment.gateway';
import { seatPoolQuantityRepository } from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import { stripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import { failure, success } from '@studiq/server/lib/service-result';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { mockStripeService } from '@studiq/server/services/mock-stripe.service';
import { SeatService } from '@studiq/server/services/seat.service';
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
  seedOrgMembership,
} from '#test/integration/helpers';

/**
 * #1511 PR4 — the paid seat count, in both directions.
 *
 * An increase is paid through Checkout and only then moves the provider
 * quantity and the pool; a decrease is scheduled for the period end, keeps the
 * higher paid count, and lowers it only when the provider reports the new
 * quantity at the renewal. The provider is a double here: the case is the pool
 * write, the marker and the fence, not Stripe.
 */
describe('AI seat right-size (#1511 PR4)', () => {
  let fixture!: BeforeResult;
  let orgId!: string;
  let adminRoleId!: string;
  let member: TestUserFixture | undefined;
  let memberRoleId!: string;
  let service!: SupabaseClient<Database>;
  let poolId!: string;
  let customerId!: string;
  let mockSeatService: SeatService;
  let stripeSeatService: SeatService;
  /** Users the fence/revoke cases create, deleted after the suite. */
  const extraUsers: TestUserFixture[] = [];

  function ctxFor(userId: string): RequestContext {
    return {
      traceId: 'ai-seat-right-size',
      userId,
      accountType: AccountType.MANAGER,
      orgRoleId: adminRoleId,
      activeOrgId: orgId,
      url: '/api/v1/organization/seats/pools',
      method: 'POST',
      groupIds: [],
      permissionScopes: {},
    };
  }

  function seatServiceWith(gateway: PaymentGateway): SeatService {
    const billing = asJson<Pick<StripeBillingRepository, 'findCustomer'>>({
      findCustomer: vi.fn().mockResolvedValue(success({ stripeCustomerId: 'cus_1' })),
    });
    return new SeatService(
      () => Promise.resolve(service),
      () => gateway,
      undefined,
      billing,
    );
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
    await seedOrgMembership({
      organizationId: orgId,
      userId: member.id,
      orgRoleId: memberRoleId,
    });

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
        stripe_customer_id: `cus_right_size_${crypto.randomUUID()}`,
        livemode: false,
      })
      .select('id')
      .single();
    if (customer.error) throw new Error(`customer create failed: ${customer.error.message}`);
    customerId = customer.data.id;

    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: `sub_right_size_${crypto.randomUUID()}`,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_lite',
      price_id: 'price_ai_lite_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: poolId,
      quantity: 3,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    // An increase is the real mock provider: the browser sees a Checkout URL,
    // and the form's completion posts `pool_quantity`.
    mockSeatService = seatServiceWith(
      new MockPaymentGateway(mockStripeService, () => 'https://studiq.test'),
    );

    // A decrease is the Stripe arm's schedule; the provider call is doubled and
    // the case is the marker plus the untouched total.
    stripeSeatService = seatServiceWith(
      asJson<PaymentGateway>({
        driver: 'stripe',
        livemode: false,
        changeQuantity: vi.fn().mockResolvedValue(
          success({
            status: 'scheduled',
            effectiveAt: '2027-02-01T00:00:00.000Z',
          }),
        ),
      }),
    );
  });

  afterAll(async () => {
    if (orgId) {
      // The mirror references the pool with ON DELETE RESTRICT.
      await service.from('billing_subscriptions').delete().eq('organization_id', orgId);
      await service.from('billing_customers').delete().eq('organization_id', orgId);
      await cleanupOrganizationDeep(orgId);
    }
    if (member) await service.auth.admin.deleteUser(member.id).catch(() => {});
    for (const user of extraUsers) {
      await service.auth.admin.deleteUser(user.id).catch(() => {});
    }
  });

  it('pays an increase through the mock checkout, then writes the total and the mirror', async () => {
    const pools = await mockSeatService.listPools(ctxFor(fixture.user.id));
    expect(pools.success).toBe(true);
    if (!pools.success) return;
    expect(pools.data.pools[0]).toMatchObject({
      planKey: 'ai_lite',
      total: 3,
      assigned: 1,
      quantity: 3,
      overAssigned: false,
    });

    // The preview and the apply both read the provider amount; the apply only
    // starts Checkout and must not move the paid count yet.
    const started = await mockSeatService.changePoolQuantity(ctxFor(fixture.user.id), poolId, {
      total: 5,
    });
    expect(started).toMatchObject({
      success: true,
      data: { status: 'payment_required' },
    });
    if (!started.success) return;
    expect(started.data.checkoutUrl).toContain('/checkout?kind=pool_quantity');

    const paidBefore = await service
      .from('org_seat_pools')
      .select('total')
      .eq('id', poolId)
      .single();
    expect(paidBefore.data?.total).toBe(3);

    // The mock form's completion: the same fenced write the Stripe webhook runs.
    const completed = await mockStripeService.handleWebhook(
      {
        type: 'checkout.session.completed',
        session_id: started.data.sessionId ?? 'session',
        plan_id: 'ai_lite',
        org_id: orgId,
        kind: 'pool_quantity',
        pool_id: poolId,
        target_quantity: 5,
      },
      AccountType.MANAGER,
      fixture.user.id,
    );
    expect(completed).toEqual(success(undefined));

    const pool = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', poolId)
      .single();
    expect(pool.data).toEqual({ total: 5, assigned: 1 });

    const mirror = await service
      .from('billing_subscriptions')
      .select('quantity, snapshot_generation')
      .eq('licence_pool_id', poolId)
      .single();
    // The quantity and the generation move in the same statement as the total.
    expect(mirror.data).toEqual({ quantity: 5, snapshot_generation: 2 });

    // The seated member keeps the licence and its tier quota.
    if (!member) throw new Error('setup did not create the seated member');
    const resolver = new EntitlementResolver(() => Promise.resolve(service));
    const resolved = await resolver.resolveEntitlements(ctxFor(member.id));
    expect(resolved.entitlements).toContain('ai.chat');
    expect(resolved.limits.max_ai_tokens_per_month).toBe(3_000_000);
  });

  it('schedules a decrease, keeps the paid count, and lowers it only on the renewal', async () => {
    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_pro', total: 5 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);

    const subscriptionId = `sub_decrease_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscriptionId,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_pro',
      price_id: 'price_ai_pro_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: 5,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    const scheduled = await stripeSeatService.changePoolQuantity(
      ctxFor(fixture.user.id),
      pool.data.id,
      { total: 3 },
    );
    expect(scheduled).toEqual(
      success({ status: 'scheduled', effectiveAt: '2027-02-01T00:00:00.000Z' }),
    );

    const afterSchedule = await service
      .from('org_seat_pools')
      .select('total')
      .eq('id', pool.data.id)
      .single();
    expect(afterSchedule.data?.total).toBe(5);

    const marker = await service
      .from('billing_subscriptions')
      .select('quantity, pending_quantity, pending_quantity_at')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(marker.data).toMatchObject({
      quantity: 5,
      pending_quantity: 3,
      pending_quantity_at: '2027-02-01T00:00:00+00:00',
    });

    const listed = await stripeSeatService.listPools(ctxFor(fixture.user.id));
    expect(listed.success).toBe(true);
    if (!listed.success) return;
    expect(listed.data.pools.find((row) => row.planKey === 'ai_pro')).toMatchObject({
      total: 5,
      quantity: 5,
      pendingQuantity: 3,
      rightSizeTarget: null,
    });

    // The renewal: the provider reports the scheduled quantity, which is the
    // only path that moves the paid count down.
    const renewed = await seatPoolQuantityRepository.applyQuantity({
      poolId: pool.data.id,
      subscriptionId,
      expectedGeneration: 1,
      quantity: 3,
    });
    expect(renewed).toEqual(success('applied'));

    const afterRenewal = await service
      .from('org_seat_pools')
      .select('total')
      .eq('id', pool.data.id)
      .single();
    expect(afterRenewal.data?.total).toBe(3);
  });

  it('caps assignments at a scheduled reduction and frees the seat on unassign', async () => {
    // One pool per (organization, plan): reuse the ai_pro row the decrease case
    // created, clear its old provider state and start from two paid seats.
    const existing = await service
      .from('org_seat_pools')
      .select('id')
      .eq('organization_id', orgId)
      .eq('plan_key', 'ai_pro')
      .maybeSingle();
    if (existing.error) throw new Error(`pool read failed: ${existing.error.message}`);
    const capPoolId = existing.data
      ? existing.data.id
      : (
          await service
            .from('org_seat_pools')
            .insert({ organization_id: orgId, plan_key: 'ai_pro', total: 2 })
            .select('id')
            .single()
        ).data?.id;
    if (!capPoolId) throw new Error('pool create failed');

    await service.from('org_seat_assignments').delete().eq('pool_id', capPoolId);
    await service.from('billing_subscriptions').delete().eq('licence_pool_id', capPoolId);
    const reset = await service.from('org_seat_pools').update({ total: 2 }).eq('id', capPoolId);
    if (reset.error) throw new Error(`pool reset failed: ${reset.error.message}`);

    const subscriptionId = `sub_cap_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscriptionId,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_pro',
      price_id: 'price_ai_pro_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: capPoolId,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    const seatUsers: TestUserFixture[] = [];
    for (let index = 0; index < 2; index += 1) {
      const user = await createTestUser({ role: 'student' });
      extraUsers.push(user);
      await seedOrgMembership({
        organizationId: orgId,
        userId: user.id,
        orgRoleId: memberRoleId,
      });
      seatUsers.push(user);
    }

    const first = await mockSeatService.assignSeat(ctxFor(fixture.user.id), {
      userId: seatUsers[0]!.id,
      poolId: capPoolId,
    });
    expect(first.success).toBe(true);
    if (!first.success) return;

    // The reduction scheduled for the renewal lowers the assignable count now.
    const marked = await seatPoolQuantityRepository.setPendingQuantity(
      subscriptionId,
      1,
      '2027-02-01T00:00:00.000Z',
    );
    expect(marked).toEqual(success(undefined));

    const refused = await mockSeatService.assignSeat(ctxFor(fixture.user.id), {
      userId: seatUsers[1]!.id,
      poolId: capPoolId,
    });
    // The code the page already handles; it reads the date from the pool row,
    // so the refusal itself carries no detail to parse (#1511 PR4 review).
    expect(refused).toEqual(failure('USAGE_LIMIT_EXCEEDED'));

    // The trigger, not only the service pre-check, enforces the same cap.
    const direct = await service.from('org_seat_assignments').insert({
      organization_id: orgId,
      pool_id: capPoolId,
      user_id: seatUsers[1]!.id,
    });
    expect(direct.error?.message).toContain('SEAT_POOL_FULL');

    const released = await mockSeatService.unassignSeat(ctxFor(fixture.user.id), first.data.id);
    expect(released).toEqual(success(undefined));

    const second = await mockSeatService.assignSeat(ctxFor(fixture.user.id), {
      userId: seatUsers[1]!.id,
      poolId: capPoolId,
    });
    expect(second.success).toBe(true);
  });

  it('refuses the reduction marker when an assignment outgrew its target', async () => {
    // The cap case left the ai_pro pool at 2 paid / 1 assigned. One more
    // assignment fills it, and the stale provider mirror is replaced so the
    // marker write is the only provider state this case reads.
    const pool = await service
      .from('org_seat_pools')
      .select('id, total, assigned')
      .eq('organization_id', orgId)
      .eq('plan_key', 'ai_pro')
      .single();
    if (pool.error) throw new Error(`pool read failed: ${pool.error.message}`);
    expect(pool.data).toMatchObject({ total: 2, assigned: 1 });
    await service.from('billing_subscriptions').delete().eq('licence_pool_id', pool.data.id);

    const extra = await createTestUser({ role: 'student' });
    extraUsers.push(extra);
    await seedOrgMembership({ organizationId: orgId, userId: extra.id, orgRoleId: memberRoleId });
    const filled = await mockSeatService.assignSeat(ctxFor(fixture.user.id), {
      userId: extra.id,
      poolId: pool.data.id,
    });
    expect(filled.success).toBe(true);

    const subscriptionId = `sub_marker_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscriptionId,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_pro',
      price_id: 'price_ai_pro_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    // Both seats are held, so a schedule to 1 was overtaken by an assignment
    // that committed after it: the marker write must refuse and change nothing.
    const refused = await seatPoolQuantityRepository.setScheduledPendingQuantity({
      poolId: pool.data.id,
      subscriptionId,
      quantity: 1,
      at: '2027-02-01T00:00:00.000Z',
    });
    expect(refused).toEqual(success('below_assigned'));

    const untouched = await service
      .from('billing_subscriptions')
      .select('pending_quantity, pending_quantity_at')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(untouched.data).toMatchObject({ pending_quantity: null, pending_quantity_at: null });

    // A target the assignments fit is written under the same pool lock.
    const applied = await seatPoolQuantityRepository.setScheduledPendingQuantity({
      poolId: pool.data.id,
      subscriptionId,
      quantity: 2,
      at: '2027-02-01T00:00:00.000Z',
    });
    expect(applied).toEqual(success('applied'));

    const recorded = await service
      .from('billing_subscriptions')
      .select('pending_quantity, pending_quantity_at')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(recorded.data).toMatchObject({
      pending_quantity: 2,
      pending_quantity_at: '2027-02-01T00:00:00+00:00',
    });
  });

  it('leaves the pool and the mirror untouched when the generation fence is lost', async () => {
    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_max', total: 2 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);

    const subscriptionId = `sub_fence_${crypto.randomUUID()}`;
    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscriptionId,
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_max',
      price_id: 'price_ai_max_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    const applied = await seatPoolQuantityRepository.applyQuantity({
      poolId: pool.data.id,
      subscriptionId,
      expectedGeneration: 9,
      quantity: 5,
    });

    expect(applied).toEqual(success('stale'));

    const poolAfter = await service
      .from('org_seat_pools')
      .select('total')
      .eq('id', pool.data.id)
      .single();
    expect(poolAfter.data?.total).toBe(2);

    const mirrorAfter = await service
      .from('billing_subscriptions')
      .select('quantity, snapshot_generation')
      .eq('stripe_subscription_id', subscriptionId)
      .single();
    expect(mirrorAfter.data).toEqual({ quantity: 2, snapshot_generation: 1 });
  });

  it('keeps the assignments when a replacement subscription still pays the pool', async () => {
    const revokeMember = await createTestUser({ role: 'student' });
    extraUsers.push(revokeMember);
    await seedOrgMembership({
      organizationId: orgId,
      userId: revokeMember.id,
      orgRoleId: memberRoleId,
    });

    // The seeded ai_lite pool (the licence plan the other cases use): its own
    // mirror is replaced by the two below, because one organization keeps one
    // active mirror per pool.
    const pool = await service
      .from('org_seat_pools')
      .select('id, total')
      .eq('organization_id', orgId)
      .eq('plan_key', 'ai_lite')
      .single();
    if (pool.error) throw new Error(`pool read failed: ${pool.error.message}`);
    await service.from('billing_subscriptions').delete().eq('licence_pool_id', pool.data.id);

    const assignment = await service.from('org_seat_assignments').insert({
      organization_id: orgId,
      pool_id: pool.data.id,
      user_id: revokeMember.id,
    });
    if (assignment.error) throw new Error(`seat assignment failed: ${assignment.error.message}`);

    const cancelledSub = `sub_cancelled_${crypto.randomUUID()}`;
    const replacementSub = `sub_replacement_${crypto.randomUUID()}`;
    const mirrorBase = {
      billing_customer_id: customerId,
      organization_id: orgId,
      plan_key: 'ai_lite',
      price_id: 'price_ai_lite_monthly',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: pool.data.total,
      snapshot_generation: 1,
    };
    const mirrors = await service.from('billing_subscriptions').insert([
      { ...mirrorBase, stripe_subscription_id: cancelledSub, status: 'canceled' },
      { ...mirrorBase, stripe_subscription_id: replacementSub, status: 'active' },
    ]);
    if (mirrors.error) throw new Error(`mirror create failed: ${mirrors.error.message}`);

    const kept = await stripeWebhookRepository.revokeSeatPool(pool.data.id, cancelledSub, false);
    expect(kept).toEqual(success('replacement'));

    const assignmentsKept = await service
      .from('org_seat_assignments')
      .select('id')
      .eq('pool_id', pool.data.id);
    expect(assignmentsKept.data).toHaveLength(2);
    const poolKept = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', pool.data.id)
      .single();
    expect(poolKept.data).toMatchObject({ total: pool.data.total, assigned: 2 });

    const removed = await service
      .from('billing_subscriptions')
      .delete()
      .eq('stripe_subscription_id', replacementSub);
    expect(removed.error).toBeNull();

    const revoked = await stripeWebhookRepository.revokeSeatPool(pool.data.id, cancelledSub, false);
    expect(revoked).toEqual(success('revoked'));

    const assignmentsGone = await service
      .from('org_seat_assignments')
      .select('id')
      .eq('pool_id', pool.data.id);
    expect(assignmentsGone.data).toEqual([]);
    const poolZeroed = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', pool.data.id)
      .single();
    expect(poolZeroed.data).toMatchObject({ total: 0, assigned: 0 });
  });

  it('refuses the paid-count functions to a signed-in client', async () => {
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

    const applied = await session.rpc('apply_seat_pool_quantity', {
      p_pool_id: crypto.randomUUID(),
      p_subscription_id: 'sub_client',
      p_expected_generation: 0,
      p_quantity: 1,
    });
    expect(applied.error?.code).toBe('42501');

    const revoked = await session.rpc('revoke_seat_pool', {
      p_pool_id: crypto.randomUUID(),
      p_subscription_id: 'sub_client',
      p_livemode: false,
    });
    expect(revoked.error?.code).toBe('42501');

    const marker = await session.rpc('set_seat_pool_pending_quantity', {
      p_pool_id: crypto.randomUUID(),
      p_subscription_id: 'sub_client',
      p_quantity: 1,
      p_at: '2027-02-01T00:00:00.000Z',
    });
    expect(marker.error?.code).toBe('42501');
  });
});
