import { expect, test } from '@playwright/test';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { asJson } from '#test/helpers/json';
import {
  cleanupSandboxSeed,
  createSandboxService,
  createSandboxStripe,
  createSandboxUser,
  ensureSandboxCatalog,
  paidPersonalPlans,
  resetSandboxBilling,
  SANDBOX_SKIP_REASON,
  type SandboxSeed,
  type SandboxUser,
  sandboxEnabled,
  sandboxPaymentRows,
  sandboxProfilePlan,
  sandboxSecretKey,
  seedSandboxSubscription,
} from '#test/stripe/sandbox';

/**
 * One browser canary for the hosted Checkout page (#1636).
 *
 * This is the only automated run that pays Stripe's hosted page. It is opt-in
 * twice: `STRIPE_SANDBOX_BROWSER=true` and the sandbox secret. The app must
 * already be served with `PAYMENT_DRIVER=stripe` and the same key; the sandbox
 * CI job starts that server, and `global-setup.ts` refuses a run that names no
 * app.
 *
 * It seeds an existing paid subscription ("Plus"), then pays only the prorated
 * difference for the next plan ("Pro") through the same billing page a customer
 * uses. The webhook cannot reach a local app, so the success page's reconcile is
 * the activation path this canary proves.
 *
 * The mock driver stays on the e2e and QA suites. This spec never runs there:
 * it is a separate Playwright config over `__tests__/stripe/browser`.
 */

const password = 'StripeBrowser1636!';
const enabled = process.env.STRIPE_SANDBOX_BROWSER === 'true' && sandboxEnabled;
const describeCanary = enabled ? test.describe : test.describe.skip;
const suiteTitle = 'Stripe hosted Checkout canary';
const skipReason = sandboxEnabled
  ? 'STRIPE_SANDBOX_BROWSER is not true; the hosted Checkout canary is skipped'
  : SANDBOX_SKIP_REASON;

/** The delta Session this run started, found by its customer when the URL lost it. */
async function canarySession(
  stripe: Stripe,
  seed: SandboxSeed | undefined,
  userId: string | undefined,
  sessionId: string | null,
): Promise<Stripe.Checkout.Session | null> {
  if (sessionId) return stripe.checkout.sessions.retrieve(sessionId);
  if (!seed) return null;
  const sessions = await stripe.checkout.sessions.list({ customer: seed.customerId, limit: 10 });
  return sessions.data.find((session) => session.metadata?.studiq_user_id === userId) ?? null;
}

describeCanary(enabled ? suiteTitle : `${suiteTitle} (${skipReason})`, () => {
  test('pays the plan difference on the hosted page and the app moves to Pro', async ({ page }) => {
    test.setTimeout(240_000);

    const appUrl = test.info().project.use.baseURL;
    if (!appUrl) throw new Error('the canary has no baseURL; run it through its Playwright config');

    const stripe = createSandboxStripe(sandboxSecretKey!);
    const service = createSandboxService();
    const catalog = await ensureSandboxCatalog({
      stripe,
      service,
      taxCode: process.env.STRIPE_PRODUCT_TAX_CODE?.trim() || null,
    });
    const plans = paidPersonalPlans(catalog.plans).flatMap((plan) => {
      const priceId = catalog.priceByPlan.get(plan.key);
      return priceId
        ? [{ key: plan.key, name: plan.name, priceId, amount: plan.priceMonthly ?? 0 }]
        : [];
    });
    const target = plans.find((plan) => plan.key === 'pro');
    if (!target) throw new Error('the sandbox catalog has no `pro` personal plan');
    // "Plus" is the paid plan just below Pro, as the plan-change design uses it.
    const plus = plans.filter((plan) => plan.amount < target.amount).at(-1);
    if (!plus) throw new Error('the sandbox catalog has no paid personal plan below Pro');

    let user: SandboxUser | undefined;
    let seed: SandboxSeed | undefined;
    let sessionId: string | null = null;

    try {
      user = await createSandboxUser(password);
      seed = await seedSandboxSubscription({
        stripe,
        service,
        userId: user.id,
        plan: plus,
      });

      const login = await page.request.post('/api/v1/auth/login', {
        data: { email: user.email, password: user.password },
        maxRetries: 2,
      });
      expect(login.ok(), `login ${user.email}: ${login.status()}`).toBe(true);

      await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: appUrl }]);
      await page.goto('/app/billing');

      // Choose Pro from the billing card's plan alternatives and confirm the
      // server's preview; nothing is charged before the dialog's confirm.
      await page.getByRole('button', { name: target.name }).click();
      const dialog = page.getByRole('dialog');
      const confirm = dialog.getByRole('button', { name: 'Pay and switch' });
      await expect(confirm, 'the upgrade preview resolved').toBeVisible({ timeout: 30_000 });
      await confirm.click();

      await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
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

      await page.waitForURL(/\/billing\/success(\?|$)/, { timeout: 90_000 });
      sessionId = new URL(page.url()).searchParams.get('session_id');
      if (!sessionId) sessionId = (await canarySession(stripe, seed, user.id, null))?.id ?? null;
      expect(sessionId, 'the canary found the delta Checkout Session').toBeTruthy();

      // The success page reconciles before it shows the result; poll the same
      // authority read the billing page uses until the plan is Pro.
      await expect
        .poll(
          async () => {
            const response = await page.request.get('/api/v1/me/personal-plan');
            if (response.status() !== 200) return null;
            const body = asJson<{ data: { key: string } }>(await response.json());
            return body.data.key;
          },
          { timeout: 90_000, intervals: [1_000, 2_000, 3_000] },
        )
        .toBe('pro');
      expect(await sandboxProfilePlan(service, user.id)).toBe('pro');

      const session = await stripe.checkout.sessions.retrieve(sessionId!);
      expect(session.payment_status, 'the hosted page took the test payment').toBe('paid');
      if (typeof session.amount_total !== 'number') throw new Error('the session has no amount');

      const after = await stripe.subscriptions.retrieve(seed.subscriptionId);
      expect(after.items.data[0]?.price.id).toBe(target.priceId);
      // Only the difference was paid: a proration or an anchor would move the
      // renewal.
      expect(after.items.data[0]?.current_period_start).toBe(seed.periodStart);

      const deltaRows = (await sandboxPaymentRows(service, user.id)).filter(
        (row) => row.stripe_checkout_session_id === sessionId,
      );
      expect(deltaRows).toHaveLength(1);
      expect(deltaRows[0]).toMatchObject({
        provider: 'stripe',
        status: 'paid',
        amount: session.amount_total,
      });
      const invoiceId = deltaRows[0]?.stripe_invoice_id;
      expect(invoiceId, 'the delta payment names its one-off invoice').toBeTruthy();
      const invoice = await stripe.invoices.retrieve(invoiceId!);
      expect(invoice.status).toBe('paid');
      expect(invoice.amount_paid).toBe(session.amount_total);
    } finally {
      // Retrieve the session even when a later assertion failed: an open one
      // would keep the subscription and the customer alive.
      const session = await canarySession(stripe, seed, user?.id, sessionId).catch(() => null);
      if (session?.status === 'open') {
        await stripe.checkout.sessions.expire(session.id).catch(() => {});
      }
      if (seed) await cleanupSandboxSeed(stripe, seed);
      if (user) {
        try {
          await resetSandboxBilling(service, user.id);
        } catch {
          // The user delete below must still run.
        }
        try {
          await service.auth.admin.deleteUser(user.id);
        } catch {
          // Best effort: the case already failed.
        }
      }
    }
  });
});
