import { AccountType, type RequestContext } from '@studiq/authz';
import { stripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { STRIPE_API_VERSION } from '@studiq/server/lib/payment/stripe-client';
import type { StripeClient } from '@studiq/server/lib/payment/stripe-client';
import { SupabaseStripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import { EntitlementResolver } from '@studiq/server/services/entitlement.resolver';
import { getSeatPlanKey } from '@studiq/server/services/seat.plan';
import { StripeWebhookService } from '@studiq/server/services/stripe-webhook.service';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asJson, json } from '#test/helpers/json';
import {
  before,
  createTestUser,
  type BeforeResult,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockUser,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { POST as assignSeat } from '@/app/(backend)/api/v1/organization/seats/assignments/route';
import { POST as startPoolCheckout } from '@/app/(backend)/api/v1/organization/seats/pools/checkout/route';
import { GET as listPools } from '@/app/(backend)/api/v1/organization/seats/pools/route';
import { POST as mockWebhook } from '@/app/(backend)/api/v1/stripe/webhook/route';

/**
 * #1511 PR3 — buy a seat pool by quantity through the mock provider.
 *
 * Covers the whole purchase path a manager uses without Stripe: the checkout
 * route resolves a licence plan and the org owner, the mock gateway returns the
 * pool form URL, and the authenticated mock completion writes the pool, the
 * mirror row and the payment. The organization plan must not move.
 */
describe('seat pool checkout (#1511 PR3)', () => {
  const baseUrl = 'http://localhost';
  let fixture!: BeforeResult;
  let orgId!: string;
  let memberRoleId!: string;
  let member: TestUserFixture | undefined;
  let service!: SupabaseClient<Database>;
  let planBefore!: string;
  let sessionId!: string;
  let poolId!: string;

  const cookies = () => ({ active_org_id: orgId });

  function post(path: string, body: unknown) {
    return createNextRequest(
      `${baseUrl}${path}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      cookies(),
    );
  }

  function ctxFor(userId: string): RequestContext {
    return {
      traceId: 'seat-pool-checkout',
      userId,
      accountType: AccountType.STUDENT,
      orgRoleId: memberRoleId,
      activeOrgId: orgId,
      url: '/api/v1/ai/chat',
      method: 'POST',
      groupIds: [],
      permissionScopes: {},
    };
  }

  beforeAll(async () => {
    fixture = await before({ role: 'manager', org: true });
    orgId = fixture.orgId!;
    service = createServiceClient();

    const org = await service.from('organizations').select('plan').eq('id', orgId).single();
    if (org.error) throw new Error(`org read failed: ${org.error.message}`);
    planBefore = org.data.plan;

    member = await createTestUser({ role: 'student' });
    const memberRole = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (memberRole.error) throw new Error(`member role missing: ${memberRole.error.message}`);
    memberRoleId = memberRole.data.id;
    await seedOrgMembership({
      organizationId: orgId,
      userId: member.id,
      orgRoleId: memberRoleId,
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockUser(fixture.user);
  });

  afterAll(async () => {
    if (orgId) {
      // The mirror references the pool with ON DELETE RESTRICT, so remove it
      // before the deep cleanup deletes the pool rows.
      await service.from('billing_subscriptions').delete().eq('organization_id', orgId);
      await service.from('billing_customers').delete().eq('organization_id', orgId);
      await cleanupOrganizationDeep(orgId);
    }
    if (member) await service.auth.admin.deleteUser(member.id).catch(() => {});
  });

  it('buys three Lite seats, writes pool and mirror, and leaves the org plan alone', async () => {
    const checkoutRes = await startPoolCheckout(
      post('/api/v1/organization/seats/pools/checkout', { planKey: 'ai_lite', quantity: 3 }),
    );
    expect(checkoutRes.status).toBe(200);
    const checkout = await json<{ success: boolean; data: { url: string; sessionId: string } }>(
      checkoutRes,
    );
    expect(checkout.success).toBe(true);
    const checkoutUrl = new URL(checkout.data.url);
    expect(checkoutUrl.searchParams.get('kind')).toBe('pool');
    expect(checkoutUrl.searchParams.get('quantity')).toBe('3');
    expect(checkoutUrl.searchParams.get('org_id')).toBe(orgId);
    sessionId = checkout.data.sessionId;

    const webhookRes = await mockWebhook(
      post('/api/v1/stripe/webhook', {
        type: 'checkout.session.completed',
        kind: 'pool',
        quantity: 3,
        session_id: sessionId,
        plan_id: 'ai_lite',
        user_id: fixture.user.id,
        org_id: orgId,
      }),
    );
    expect(webhookRes.status).toBe(200);

    const pool = await service
      .from('org_seat_pools')
      .select('id, plan_key, total, assigned')
      .eq('organization_id', orgId)
      .single();
    expect(pool.error).toBeNull();
    expect(pool.data).toMatchObject({ plan_key: 'ai_lite', total: 3, assigned: 0 });
    poolId = pool.data!.id;

    const mirror = await service
      .from('billing_subscriptions')
      .select('licence_pool_id, quantity, plan_key, user_id, status')
      .eq('organization_id', orgId)
      .single();
    expect(mirror.error).toBeNull();
    expect(mirror.data).toMatchObject({
      licence_pool_id: poolId,
      quantity: 3,
      plan_key: 'ai_lite',
      user_id: null,
      status: 'active',
    });

    const org = await service.from('organizations').select('plan').eq('id', orgId).single();
    expect(org.data?.plan).toBe(planBefore);

    // The seat resolves the tier quota for its assigned member.
    const assigned = await assignSeat(
      post('/api/v1/organization/seats/assignments', { userId: member.id, poolId }),
    );
    expect(assigned.status).toBe(201);

    const resolver = new EntitlementResolver(() => Promise.resolve(service));
    const resolved = await resolver.resolveEntitlements(ctxFor(member.id));
    expect(resolved.entitlements).toContain('ai.chat');
    expect(resolved.limits.max_ai_tokens_per_day).toBe(100_000);
  });

  it('refuses a second checkout for the same tier with CONFLICT', async () => {
    const res = await startPoolCheckout(
      post('/api/v1/organization/seats/pools/checkout', { planKey: 'ai_lite', quantity: 3 }),
    );

    expect(res.status).toBe(409);
    const body = await json<{ success: boolean; error: string }>(res);
    expect(body).toMatchObject({ success: false, error: 'CONFLICT' });
  });

  it('ends the licence on a provider-side cancel and makes the tier buyable again', async () => {
    const subscriptionId = `mock_pool_${orgId}_ai_lite`;
    const subscription = asJson<Stripe.Subscription>({
      id: subscriptionId,
      object: 'subscription',
      customer: `mock_customer_${orgId}`,
      status: 'canceled',
      metadata: {
        studiq_owner_type: 'org',
        studiq_user_id: fixture.user.id,
        studiq_org_id: orgId,
        studiq_plan_key: 'ai_lite',
        studiq_billing_cycle: 'monthly',
        studiq_livemode: 'false',
        studiq_seat_pool: 'new',
      },
      items: {
        data: [
          {
            current_period_start: 1_700_000_000,
            current_period_end: 1_702_592_000,
            price: { id: 'mock_price_ai_lite' },
            quantity: 3,
          },
        ],
      },
      cancel_at_period_end: false,
      cancel_at: null,
      canceled_at: 1_700_000_600,
      livemode: false,
    });
    const event = asJson<Stripe.Event>({
      id: `evt_pool_cancel_${orgId}`,
      object: 'event',
      api_version: STRIPE_API_VERSION,
      created: 1_700_000_700,
      livemode: false,
      type: 'customer.subscription.deleted',
      data: { object: subscription },
    });
    const client = asJson<StripeClient>({
      webhooks: { constructEvent: () => event },
      subscriptions: { retrieve: () => Promise.resolve(subscription) },
    });
    const webhook = new StripeWebhookService({
      client,
      webhookSecret: 'whsec_test',
      livemode: false,
      repository: new SupabaseStripeWebhookRepository(() => service),
    });

    await expect(webhook.handle('{"raw":"body"}', 't=1,v1=signature')).resolves.toEqual({
      success: true,
      data: { received: true },
    });

    // The pool row and the mirror remain as history; the seats do not.
    const assignments = await service
      .from('org_seat_assignments')
      .select('id')
      .eq('organization_id', orgId);
    expect(assignments.error).toBeNull();
    expect(assignments.data).toEqual([]);

    const pool = await service
      .from('org_seat_pools')
      .select('total, assigned')
      .eq('id', poolId)
      .single();
    expect(pool.data).toMatchObject({ total: 0, assigned: 0 });

    expect(await getSeatPlanKey(ctxFor(member!.id), service)).toEqual({
      success: true,
      data: null,
    });
    const resolved = await new EntitlementResolver(() =>
      Promise.resolve(service),
    ).resolveEntitlements(ctxFor(member!.id));
    expect(resolved.entitlements).not.toContain('ai.chat');

    // A cancelled pool is history, not current state: the list hides it and the
    // duplicate guard no longer refuses the tier.
    const listed = await listPools(
      createNextRequest(`${baseUrl}/api/v1/organization/seats/pools`, { method: 'GET' }, cookies()),
    );
    expect(listed.status).toBe(200);
    expect(await json<{ success: boolean; data: unknown[] }>(listed)).toMatchObject({
      success: true,
      data: [],
    });

    const rebuy = await startPoolCheckout(
      post('/api/v1/organization/seats/pools/checkout', { planKey: 'ai_lite', quantity: 3 }),
    );
    expect(rebuy.status).toBe(200);
  });

  it('does not let the pool row satisfy the organization plan read', async () => {
    const active = await stripeBillingRepository.findActiveSubscription(
      { type: 'org', orgId, userId: fixture.user.id, accountType: AccountType.MANAGER },
      false,
    );

    expect(active).toEqual({ success: true, data: null });
  });
});
