import { expect, test } from '@playwright/test';
import { asJson } from '#test/helpers/json';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  createSandboxService,
  createSandboxStripe,
  ensureSandboxCatalog,
  paidPersonalPlans,
  resolveSandboxSecretKey,
  SANDBOX_SKIP_REASON,
} from '#test/stripe/sandbox';

/**
 * One browser canary for the hosted Checkout page (#1636).
 *
 * This is the only automated run that pays Stripe's hosted page. It is opt-in
 * twice: `STRIPE_SANDBOX_BROWSER=1` and the sandbox secret. The app must already
 * be served with `PAYMENT_DRIVER=stripe` and the same key; the sandbox CI job
 * starts that server.
 *
 * The mock driver stays on the e2e and QA suites. This spec never runs there:
 * it is a separate Playwright config over `__tests__/stripe/browser`.
 */

const password = 'StripeBrowser1636!';
const secretKey = process.env.STRIPE_SANDBOX_SECRET_KEY ? resolveSandboxSecretKey() : null;
const enabled = process.env.STRIPE_SANDBOX_BROWSER === '1' && secretKey !== null;
const describeCanary = enabled ? test.describe : test.describe.skip;

function objectId(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === 'string' ? value : value.id;
}

describeCanary(`Stripe hosted Checkout canary (${SANDBOX_SKIP_REASON})`, () => {
  test('pays the hosted page and the app moves to the bought plan', async ({ page }) => {
    test.setTimeout(180_000);

    const stripe = createSandboxStripe(secretKey!);
    const service = createSandboxService();
    const catalog = await ensureSandboxCatalog({
      stripe,
      service,
      taxCode: process.env.STRIPE_PRODUCT_TAX_CODE?.trim() || null,
    });
    const plan = paidPersonalPlans(catalog.plans)[0];
    if (!plan) throw new Error('the sandbox account has no paid personal plan');

    let user: TestUserFixture | undefined;
    let paidSessionId: string | null = null;
    let subscriptionId: string | null = null;
    let customerId: string | null = null;

    try {
      user = await createTestUser({ role: 'student', password });

      const login = await page.request.post('/api/v1/auth/login', {
        data: { email: user.email, password: user.password },
        maxRetries: 2,
      });
      expect(login.ok(), `login ${user.email}: ${login.status()}`).toBe(true);

      const host = new URL(process.env.STRIPE_SANDBOX_APP_URL ?? 'http://localhost:3000').hostname;
      await page
        .context()
        .addCookies([{ name: 'NEXT_LOCALE', value: 'pl', domain: host, path: '/' }]);

      // The app's stripe-mode checkout entry starts the hosted session on mount.
      await page.goto(`/checkout?plan_id=${plan.key}`);
      await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 });

      await page.locator('#cardNumber').fill('4242424242424242');
      await page.locator('#cardExpiry').fill('1230');
      await page.locator('#cardCvc').fill('123');
      if (await page.locator('#billingName').count()) {
        await page.locator('#billingName').fill('Sandbox Canary');
      }
      if (await page.locator('#billingPostalCode').count()) {
        await page.locator('#billingPostalCode').fill('00-001');
      }
      await page.locator('button[type="submit"]').first().click();

      await page.waitForURL(/\/billing\/success(\?|$)/, { timeout: 60_000 }).catch(() => undefined);

      // The success page reconciles the session; a webhook cannot reach a local
      // app, so the reconcile call is the activation path this canary proves.
      await page.waitForURL(/\/billing\/success|\/dashboard/, { timeout: 30_000 });
      let sessionId = new URL(page.url()).searchParams.get('session_id');
      if (!sessionId) {
        // The page may already have redirected to the dashboard; the API still
        // holds the completed session for this customer.
        const sessions = await stripe.checkout.sessions.list({ limit: 10 });
        const completed = sessions.data.find(
          (session) =>
            session.status === 'complete' && session.metadata?.studiq_user_id === user!.id,
        );
        sessionId = completed?.id ?? null;
      }
      expect(sessionId, 'the canary found the completed Checkout Session').toBeTruthy();
      paidSessionId = sessionId;

      const session = await stripe.checkout.sessions.retrieve(sessionId!);
      expect(session.payment_status, 'the hosted page took the test payment').toBe('paid');
      expect(session.amount_total).toBe(plan.priceMonthly);
      customerId = objectId(session.customer);
      subscriptionId = objectId(session.subscription);

      const planResponse = await page.request.get('/api/v1/me/personal-plan');
      expect(planResponse.status(), 'GET /api/v1/me/personal-plan').toBe(200);
      const body = asJson<{ data: { key: string } }>(await planResponse.json());
      expect(body.data.key, 'the app moved to the bought plan').toBe(plan.key);
    } finally {
      if (user) {
        await service.from('payments').delete().eq('user_id', user.id);
        await service.from('billing_subscriptions').delete().eq('user_id', user.id);
        await service.from('billing_customers').delete().eq('user_id', user.id);
        if (paidSessionId) await stripe.checkout.sessions.expire(paidSessionId).catch(() => {});
        if (subscriptionId) await stripe.subscriptions.cancel(subscriptionId).catch(() => {});
        if (customerId) await stripe.customers.del(customerId).catch(() => {});
        await service.auth.admin.deleteUser(user.id).catch(() => {});
      }
    }
  });
});
