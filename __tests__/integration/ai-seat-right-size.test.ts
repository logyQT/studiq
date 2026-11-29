import { AccountType, type RequestContext } from '@studiq/authz';
import type { PaymentGateway } from '@studiq/server/lib/payment/payment-gateway';
import { success } from '@studiq/server/lib/service-result';
import type { StripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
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
});
