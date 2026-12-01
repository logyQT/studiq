import { AccountType, type RequestContext } from '@studiq/authz';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import { SupabaseStripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import { failure, success } from '@studiq/server/lib/service-result';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { SeatService } from '@studiq/server/services/seat.service';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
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
 * #1511 PR4 — a pool whose provider bills fewer seats than are assigned.
 *
 * The product cannot write `total < assigned`, so the state arrives from the
 * provider: the mirror bills 2 while three members hold a seat of a 5-seat pool.
 * The read reports the mismatch, and both the preview and the apply refuse it
 * instead of hiding it behind a quantity change.
 */
describe('AI seat pool over-assigned (#1511 PR4)', () => {
  let fixture!: BeforeResult;
  let orgId!: string;
  let adminRoleId!: string;
  const members: TestUserFixture[] = [];
  let service!: SupabaseClient<Database>;
  let poolId!: string;
  let gateway: PaymentGateway;
  let seatService: SeatService;

  function ctxFor(userId: string): RequestContext {
    return {
      traceId: 'ai-seat-over-assigned',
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

    for (let index = 0; index < 3; index += 1) {
      const member = await createTestUser({ role: 'student' });
      await seedOrgMembership({
        organizationId: orgId,
        userId: member.id,
        orgRoleId: memberRole.data.id,
      });
      members.push(member);
    }

    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 5 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);
    poolId = pool.data.id;

    for (const member of members) {
      const assigned = await service
        .from('org_seat_assignments')
        .insert({ organization_id: orgId, pool_id: poolId, user_id: member.id });
      if (assigned.error) throw new Error(`seat assignment failed: ${assigned.error.message}`);
    }

    const customer = await service
      .from('billing_customers')
      .insert({
        organization_id: orgId,
        stripe_customer_id: `cus_over_assigned_${crypto.randomUUID()}`,
        livemode: false,
      })
      .select('id')
      .single();
    if (customer.error) throw new Error(`customer create failed: ${customer.error.message}`);

    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: `sub_over_assigned_${crypto.randomUUID()}`,
      billing_customer_id: customer.data.id,
      organization_id: orgId,
      plan_key: 'ai_lite',
      price_id: 'price_ai_lite_monthly',
      status: 'active',
      livemode: false,
      licence_pool_id: poolId,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);

    gateway = asJson<PaymentGateway>({
      driver: 'stripe',
      livemode: false,
      previewQuantity: vi.fn().mockResolvedValue(failure('INTERNAL_SERVER')),
      changeQuantity: vi.fn().mockResolvedValue(failure('INTERNAL_SERVER')),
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
      await service.from('billing_subscriptions').delete().eq('organization_id', orgId);
      await service.from('billing_customers').delete().eq('organization_id', orgId);
      await cleanupOrganizationDeep(orgId);
    }
    for (const member of members) {
      await service.auth.admin.deleteUser(member.id).catch(() => {});
    }
  });

  it('reports the mismatch, and refuses to change the count without writing', async () => {
    const pools = await seatService.listPools(ctxFor(fixture.user.id));
    expect(pools.success).toBe(true);
    if (!pools.success) return;
    expect(pools.data.pools[0]).toMatchObject({
      total: 5,
      assigned: 3,
      quantity: 2,
      overAssigned: true,
      // The proposal still comes from the product total.
      rightSizeTarget: 3,
    });

    const preview = await seatService.previewPoolQuantity(ctxFor(fixture.user.id), poolId, {
      total: 4,
    });
    expect(preview).toEqual(failure('CONFLICT'));

    const changed = await seatService.changePoolQuantity(ctxFor(fixture.user.id), poolId, {
      total: 4,
    });
    expect(changed).toEqual(failure('CONFLICT'));
    expect(gateway.previewQuantity).not.toHaveBeenCalled();
    expect(gateway.changeQuantity).not.toHaveBeenCalled();

    const pool = await service.from('org_seat_pools').select('total').eq('id', poolId).single();
    expect(pool.data?.total).toBe(5);
    const mirror = await service
      .from('billing_subscriptions')
      .select('quantity, snapshot_generation')
      .eq('licence_pool_id', poolId)
      .single();
    expect(mirror.data).toEqual({ quantity: 2, snapshot_generation: 1 });
  });
});

/**
 * The webhook's pool write when the provider bills fewer seats than are
 * assigned. The CHECK refuses `total < assigned`; the repository must answer
 * that refusal as a domain outcome, not as a failed event, and must not move
 * the total. The mirror already carries the provider truth.
 */
describe('upsertSeatPool over-assigned (#1511 PR4)', () => {
  const PLAN_KEY = 'ai_lite';
  let fixture!: BeforeResult;
  let orgId!: string;
  const members: TestUserFixture[] = [];
  let service!: SupabaseClient<Database>;
  let poolId!: string;

  beforeAll(async () => {
    fixture = await before({ role: 'manager', org: true });
    orgId = fixture.orgId!;
    service = createServiceClient();

    const memberRole = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (memberRole.error) throw new Error(`member role missing: ${memberRole.error.message}`);

    for (let index = 0; index < 3; index += 1) {
      const member = await createTestUser({ role: 'student' });
      await seedOrgMembership({
        organizationId: orgId,
        userId: member.id,
        orgRoleId: memberRole.data.id,
      });
      members.push(member);
    }

    const pool = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: PLAN_KEY, total: 3 })
      .select('id')
      .single();
    if (pool.error) throw new Error(`pool create failed: ${pool.error.message}`);
    poolId = pool.data.id;

    for (const member of members) {
      const assigned = await service
        .from('org_seat_assignments')
        .insert({ organization_id: orgId, pool_id: poolId, user_id: member.id });
      if (assigned.error) throw new Error(`seat assignment failed: ${assigned.error.message}`);
    }

    const customer = await service
      .from('billing_customers')
      .insert({
        organization_id: orgId,
        stripe_customer_id: `cus_over_assigned_write_${crypto.randomUUID()}`,
        livemode: false,
      })
      .select('id')
      .single();
    if (customer.error) throw new Error(`customer create failed: ${customer.error.message}`);

    const mirror = await service.from('billing_subscriptions').insert({
      stripe_subscription_id: `sub_over_assigned_write_${crypto.randomUUID()}`,
      billing_customer_id: customer.data.id,
      organization_id: orgId,
      plan_key: PLAN_KEY,
      price_id: `price_${PLAN_KEY}_monthly`,
      status: 'active',
      livemode: false,
      licence_pool_id: poolId,
      quantity: 2,
      snapshot_generation: 1,
    });
    if (mirror.error) throw new Error(`mirror create failed: ${mirror.error.message}`);
  });

  afterAll(async () => {
    if (orgId) {
      await service.from('billing_subscriptions').delete().eq('organization_id', orgId);
      await service.from('billing_customers').delete().eq('organization_id', orgId);
      await cleanupOrganizationDeep(orgId);
    }
    for (const member of members) {
      await service.auth.admin.deleteUser(member.id).catch(() => {});
    }
  });

  it('answers over-assigned and leaves the total alone when the provider bills fewer seats', async () => {
    const repository = new SupabaseStripeWebhookRepository(() => service);

    const result = await repository.upsertSeatPool({
      organizationId: orgId,
      planKey: PLAN_KEY,
      total: 2,
    });

    expect(result).toEqual(success({ id: poolId, overAssigned: { assigned: 3 } }));
    const pool = await service.from('org_seat_pools').select('total').eq('id', poolId).single();
    expect(pool.data?.total).toBe(3);
  });
});
