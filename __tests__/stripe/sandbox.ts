import {
  type BootstrapPrice,
  type CatalogPlanForBootstrap,
  selectBootstrapPrices,
} from '@studiq/server/lib/payment/stripe-bootstrap';
import { bootstrapStripeCatalog } from '@studiq/server/lib/payment/stripe-bootstrap-runner';
import { STRIPE_API_VERSION } from '@studiq/server/lib/payment/stripe-client';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import type { Database } from '@studiq/server/types/database';
import { resolveE2eApp } from '#test/helpers/e2e-app-url';
import { buildAccount, createSeedDb, ensureAccount, randomTag } from '#test/helpers/tenant-seed';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Shared setup for the dedicated Stripe sandbox suite (#1636).
 *
 * The suite runs against its own test-mode account, never the operator's dev
 * account: `STRIPE_SANDBOX_SECRET_KEY` is a separate repository secret. When it
 * is absent every spec is skipped, so a normal PR never needs Stripe.
 *
 * Only a full test-mode secret key is accepted. A live key, a restricted key or
 * a publishable key is a configuration error, not a reason to skip: the suite
 * must fail loudly before it can touch an account it does not own.
 */

const SANDBOX_SECRET_NAME = 'STRIPE_SANDBOX_SECRET_KEY';
export const SANDBOX_SKIP_REASON = `${SANDBOX_SECRET_NAME} is not set; the Stripe sandbox suite is skipped`;

function resolveSandboxSecretKey(
  raw: string | undefined = process.env.STRIPE_SANDBOX_SECRET_KEY,
): string | null {
  const key = raw?.trim();
  if (!key) return null;

  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) {
    throw new Error(`${SANDBOX_SECRET_NAME} is a live key; the sandbox suite refuses live mode`);
  }
  if (!key.startsWith('sk_test_') || key.length <= 'sk_test_'.length) {
    throw new Error(
      `${SANDBOX_SECRET_NAME} must be a test-mode secret key (sk_test_...); publishable and restricted keys are refused`,
    );
  }
  return key;
}

export const sandboxSecretKey = resolveSandboxSecretKey();
export const sandboxEnabled = sandboxSecretKey !== null;

export function createSandboxStripe(secretKey: string): Stripe {
  return new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
}

export function createSandboxService(): SupabaseClient<Database> {
  return createServiceClient();
}

export interface SandboxPlan extends CatalogPlanForBootstrap {
  scope: string;
}

async function loadSandboxPlans(service: SupabaseClient<Database>): Promise<SandboxPlan[]> {
  const { data, error } = await service
    .from('subscription_plans')
    .select('key, name, price_monthly, currency, is_active, sort_order, scope')
    .eq('is_active', true)
    .order('sort_order', { ascending: true });
  if (error) throw new Error(`subscription_plans: ${error.message}`);

  return dbRows(data).map((plan) => ({
    key: plan.key,
    name: plan.name,
    priceMonthly: plan.price_monthly ?? 0,
    currency: plan.currency,
    isActive: Boolean(plan.is_active),
    sortOrder: plan.sort_order ?? 0,
    scope: plan.scope,
  }));
}

export interface SandboxCatalog {
  plans: SandboxPlan[];
  rows: BootstrapPrice[];
  priceByPlan: Map<string, string>;
  productsCreated: number;
  pricesCreated: number;
  pricesReused: number;
}

/**
 * The catalog the account must hold: the same pure selection the bootstrap
 * script uses, then the same idempotent writes. A repeated call creates
 * nothing; the account invariant fails if it finds a Product or monthly Price
 * the catalog does not name.
 */
export async function ensureSandboxCatalog(input: {
  stripe: Stripe;
  service: SupabaseClient<Database>;
  taxCode?: string | null;
}): Promise<SandboxCatalog> {
  const plans = await loadSandboxPlans(input.service);
  const { prices: rows, errors } = selectBootstrapPrices(plans);
  if (errors.length > 0) {
    throw new Error(`catalog validation failed: ${errors.join('; ')}`);
  }

  const priceByPlan = new Map<string, string>();
  const counts = await bootstrapStripeCatalog({
    stripe: input.stripe,
    prices: rows,
    livemode: false,
    taxCode: input.taxCode ?? null,
    onPrice: async (row, price) => {
      priceByPlan.set(row.planKey, price.id);
      const { error } = await input.service.from('stripe_prices').upsert(
        {
          plan_key: row.planKey,
          billing_cycle: row.billingCycle,
          stripe_price_id: price.id,
          currency: row.currency.toUpperCase(),
          unit_amount: row.unitAmount,
          interval: row.interval,
          livemode: false,
          active: true,
          synced_at: new Date().toISOString(),
        },
        { onConflict: 'plan_key,billing_cycle,livemode' },
      );
      if (error)
        throw new Error(`stripe_prices upsert failed for ${row.planKey}: ${error.message}`);
    },
  });

  // A local database that already held another account's mapping would make
  // the mirror invariant fail for a reason that is not account drift. Deactivate
  // plans the catalog no longer sells, exactly as the bootstrap script does.
  const activePlanKeys = new Set(rows.map((row) => row.planKey));
  const { data: mapped, error: mappedError } = await input.service
    .from('stripe_prices')
    .select('plan_key')
    .eq('livemode', false)
    .eq('active', true);
  if (mappedError) throw new Error(`stripe_prices: ${mappedError.message}`);

  const stalePlanKeys = [
    ...new Set(
      dbRows(mapped)
        .map((row) => row.plan_key)
        .filter((planKey) => !activePlanKeys.has(planKey)),
    ),
  ];
  if (stalePlanKeys.length > 0) {
    const { error } = await input.service
      .from('stripe_prices')
      .update({ active: false })
      .eq('livemode', false)
      .in('plan_key', stalePlanKeys);
    if (error) throw new Error(`could not deactivate stale stripe_prices: ${error.message}`);
  }

  return {
    plans,
    rows,
    priceByPlan,
    productsCreated: counts.productsCreated,
    pricesCreated: counts.pricesCreated,
    pricesReused: counts.pricesReused,
  };
}

export async function listActiveProducts(stripe: Stripe): Promise<Stripe.Product[]> {
  return stripe.products.list({ limit: 100, active: true }).autoPagingToArray({ limit: 10_000 });
}

/**
 * Every active Price that belongs to one of the StudiQ Products. Filtering by
 * Product membership, not by lookup-key prefix, is what makes an extra one-off
 * or yearly Price visible to the account invariant.
 */
export async function listStudiqPrices(
  stripe: Stripe,
  products: readonly Stripe.Product[],
): Promise<Stripe.Price[]> {
  const productIds = new Set(products.map((product) => product.id));
  const prices = await stripe.prices
    .list({ limit: 100, active: true })
    .autoPagingToArray({ limit: 10_000 });
  return prices.filter((price) => {
    const productId = typeof price.product === 'string' ? price.product : price.product.id;
    return productIds.has(productId);
  });
}

export function paidPersonalPlans(plans: readonly SandboxPlan[]): SandboxPlan[] {
  return plans
    .filter((plan) => plan.scope === 'personal' && (plan.priceMonthly ?? 0) > 0)
    .toSorted((left, right) => (left.priceMonthly ?? 0) - (right.priceMonthly ?? 0));
}

export interface SandboxSeed {
  customerId: string;
  subscriptionId: string;
  periodStart: number;
}

export interface SandboxUser {
  id: string;
  email: string;
  password: string;
}

/**
 * A student account for the browser canary. It goes through the shared tenant
 * seeder directly, not `createTestUser`: that module imports Vitest for its API
 * helpers, and Playwright loads the spec as CommonJS, where Vitest refuses to
 * load.
 */
export async function createSandboxUser(password: string): Promise<SandboxUser> {
  const email = `stripe-browser-${randomTag()}@dev.local`;
  const account = buildAccount(`user:${crypto.randomUUID()}`, 'user', 'student', {
    email,
    password,
    name: `Stripe browser ${randomTag(4)}`,
  });
  const seeded = await ensureAccount(createSeedDb(), account);
  return { id: seeded.id, email: seeded.email, password };
}

/**
 * The "already subscribed" state a plan change starts from: a real test-mode
 * Customer and subscription on `plan.priceId`, plus the local customer,
 * subscription and profile rows a webhook would otherwise have written. The
 * hosted Checkout canary cannot receive a webhook, so it seeds this state and
 * the browser pays only the difference.
 */
export async function seedSandboxSubscription(input: {
  stripe: Stripe;
  service: SupabaseClient<Database>;
  userId: string;
  plan: { key: string; priceId: string };
}): Promise<SandboxSeed> {
  const customer = await input.stripe.customers.create({
    email: `stripe-sandbox-${input.userId}@example.test`,
    payment_method: 'pm_card_visa',
    invoice_settings: { default_payment_method: 'pm_card_visa' },
    metadata: { studiq_owner_type: 'user', studiq_user_id: input.userId },
  });

  let subscription: Stripe.Subscription | undefined;
  try {
    subscription = await input.stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: input.plan.priceId, quantity: 1 }],
      metadata: {
        studiq_owner_type: 'user',
        studiq_user_id: input.userId,
        studiq_org_id: '',
        studiq_plan_key: input.plan.key,
        studiq_billing_cycle: 'monthly',
        studiq_livemode: 'false',
      },
      // Mirror what Checkout creates: classic billing mode.
      billing_mode: { type: 'classic' },
    });

    const item = subscription.items.data.at(0);
    if (!item || typeof item.current_period_start !== 'number') {
      throw new Error(`seeded subscription ${subscription.id} has no period`);
    }
    if (subscription.status !== 'active' && subscription.status !== 'trialing') {
      throw new Error(`seeded subscription ${subscription.id} is ${subscription.status}`);
    }

    const { data: customerRow, error: customerError } = await input.service
      .from('billing_customers')
      .insert({ user_id: input.userId, stripe_customer_id: customer.id, livemode: false })
      .select('id')
      .single();
    if (customerError) throw new Error(`billing_customers: ${customerError.message}`);

    const { error: subscriptionError } = await input.service.from('billing_subscriptions').insert({
      stripe_subscription_id: subscription.id,
      billing_customer_id: customerRow.id,
      user_id: input.userId,
      plan_key: input.plan.key,
      price_id: input.plan.priceId,
      status: subscription.status,
      current_period_start: new Date(item.current_period_start * 1000).toISOString(),
      current_period_end:
        typeof item.current_period_end === 'number'
          ? new Date(item.current_period_end * 1000).toISOString()
          : null,
      livemode: false,
    });
    if (subscriptionError) throw new Error(`billing_subscriptions: ${subscriptionError.message}`);

    const { error: profileError } = await input.service
      .from('profiles')
      .update({ personal_plan_key: input.plan.key })
      .eq('id', input.userId);
    if (profileError) throw new Error(`profiles: ${profileError.message}`);

    return {
      customerId: customer.id,
      subscriptionId: subscription.id,
      periodStart: item.current_period_start,
    };
  } catch (error) {
    // Never leak a customer or subscription when the seed cannot be completed.
    if (subscription) await input.stripe.subscriptions.cancel(subscription.id).catch(() => {});
    await input.stripe.customers.del(customer.id).catch(() => {});
    throw error;
  }
}

/** Delete the local rows a case wrote and return the profile to the free plan. */
export async function resetSandboxBilling(
  service: SupabaseClient<Database>,
  userId: string,
): Promise<void> {
  for (const table of ['payments', 'billing_subscriptions', 'billing_customers'] as const) {
    const { error } = await service.from(table).delete().eq('user_id', userId);
    if (error) throw new Error(`${table}: ${error.message}`);
  }
  const { error } = await service
    .from('profiles')
    .update({ personal_plan_key: 'free' })
    .eq('id', userId);
  if (error) throw new Error(`profiles: ${error.message}`);
}

/** Cancel the seeded subscription and delete its Customer. */
export async function cleanupSandboxSeed(stripe: Stripe, seed: SandboxSeed): Promise<void> {
  await stripe.subscriptions.cancel(seed.subscriptionId).catch(() => {});
  await stripe.customers.del(seed.customerId).catch(() => {});
}

export async function sandboxProfilePlan(
  service: SupabaseClient<Database>,
  userId: string,
): Promise<string | null> {
  const { data, error } = await service
    .from('profiles')
    .select('personal_plan_key')
    .eq('id', userId)
    .single();
  if (error) throw new Error(error.message);
  return data.personal_plan_key;
}

export interface SandboxPaymentRow {
  stripe_invoice_id: string | null;
  stripe_checkout_session_id: string | null;
  amount: number;
  provider: string;
  status: string;
}

export async function sandboxPaymentRows(
  service: SupabaseClient<Database>,
  userId: string,
): Promise<SandboxPaymentRow[]> {
  const { data, error } = await service
    .from('payments')
    .select('stripe_invoice_id, stripe_checkout_session_id, amount, provider, status')
    .eq('user_id', userId)
    .order('paid_at', { ascending: true });
  if (error) throw new Error(error.message);
  return dbRows(data);
}

/**
 * The app URL the canary drives: `STRIPE_SANDBOX_APP_URL` first, then the
 * repository's own e2e resolution (`APP_URL`, `.dev/env.json`, CI's `:3000`).
 * It never throws, because Playwright's config is also read by tooling; the
 * canary's global setup refuses a run that resolves nothing.
 */
export function sandboxAppUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.STRIPE_SANDBOX_APP_URL?.trim();
  if (explicit) return explicit;
  return resolveE2eApp({ env })?.url ?? null;
}
