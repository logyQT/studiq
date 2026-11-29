import { AccountType, type RequestContext } from '@studiq/authz';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import { seatPoolQuantityRepository } from '@studiq/server/lib/payment/seat-pool-quantity.repository';
import { stripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import { success } from '@studiq/server/lib/service-result';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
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
 * #1511 PR4 — right-size a paid seat pool.
 *
 * Three paid seats with one assigned propose one; the confirmed decrease moves
 * the mirror's quantity and the pool total in one fenced statement, and the
 * seated member keeps the licence and its tier quota. The provider is a double:
 * the case is the fence and the two writes, not Stripe.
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
  let gateway: PaymentGateway;
  let seatService: SeatService;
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

    gateway = asJson<PaymentGateway>({
      driver: 'stripe',
      livemode: false,
      previewQuantity: vi.fn(
        (input: { currentQuantity: number; targetQuantity: number; unitAmount: number }) =>
          Promise.resolve(
            success({
              direction: input.targetQuantity < input.currentQuantity ? 'downgrade' : 'upgrade',
              currentPlanKey: 'ai_lite',
              targetPlanKey: 'ai_lite',
              amountDue: (input.targetQuantity - input.currentQuantity) * input.unitAmount,
              currency: 'PLN',
              effectiveAt: '2026-12-01T00:00:00.000Z',
              resumesAtPeriodEnd: false,
              replacesPendingPlanKey: null,
              blockedBySchedule: false,
            }),
          ),
      ),
      changeQuantity: vi.fn().mockResolvedValue(success({ status: 'applied' })),
    });
    const billing = asJson<Pick<StripeBillingRepository, 'findCustomer'>>({
      findCustomer: vi.fn().mockResolvedValue(success({ stripeCustomerId: 'cus_1' })),
    });
    seatService = new SeatService(
      () => Promise.resolve(service),
      () => gateway,
      undefined,
      billing,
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

  it('proposes the assigned count, then moves the mirror and the pool together', async () => {
    if (!member) throw new Error('setup did not create the seated member');
    const pools = await seatService.listPools(ctxFor(fixture.user.id));
    expect(pools.success).toBe(true);
    if (!pools.success) return;
    expect(pools.data[0]).toMatchObject({
      planKey: 'ai_lite',
      total: 3,
      assigned: 1,
      quantity: 3,
      overAssigned: false,
      rightSizeTarget: 1,
    });

    const preview = await seatService.previewPoolQuantity(ctxFor(fixture.user.id), poolId, {
      total: 1,
    });
    expect(preview).toMatchObject({ success: true, data: { amountDue: -3998 } });

    const changed = await seatService.changePoolQuantity(ctxFor(fixture.user.id), poolId, {
      total: 1,
    });
    expect(changed).toEqual(success({ status: 'applied' }));

    const pool = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', poolId)
      .single();
    expect(pool.data).toEqual({ total: 1, assigned: 1 });

    const mirror = await service
      .from('billing_subscriptions')
      .select('quantity, snapshot_generation')
      .eq('licence_pool_id', poolId)
      .single();
    // The quantity and the generation move in the same statement as the total.
    expect(mirror.data).toEqual({ quantity: 1, snapshot_generation: 2 });

    // The decrease did not revoke the seat the member still holds.
    const resolver = new EntitlementResolver(() => Promise.resolve(service));
    const resolved = await resolver.resolveEntitlements(ctxFor(member.id));
    expect(resolved.entitlements).toContain('ai.chat');
    expect(resolved.limits.max_ai_tokens_per_day).toBe(100_000);

    const after = await seatService.listPools(ctxFor(fixture.user.id));
    expect(after.success).toBe(true);
    if (!after.success) return;
    expect(after.data[0]).toMatchObject({
      total: 1,
      quantity: 1,
      rightSizeTarget: null,
      overAssigned: false,
    });
  });

  it('leaves the pool and the mirror untouched when the generation fence is lost', async () => {
    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_pro', total: 2 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);

    const subscriptionId = `sub_fence_${crypto.randomUUID()}`;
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

    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_max', total: 2 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);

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
      plan_key: 'ai_max',
      price_id: 'price_ai_max_monthly',
      livemode: false,
      licence_pool_id: pool.data.id,
      quantity: 2,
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
    expect(assignmentsKept.data).toHaveLength(1);
    const poolKept = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', pool.data.id)
      .single();
    expect(poolKept.data).toMatchObject({ total: 2, assigned: 1 });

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
  });
});
