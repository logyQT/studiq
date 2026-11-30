import {
  type BootstrapPrice,
  type CatalogPlanForBootstrap,
  selectBootstrapPrices,
} from '@studiq/server/lib/payment/stripe-bootstrap';
import { bootstrapStripeCatalog } from '@studiq/server/lib/payment/stripe-bootstrap-runner';
import { STRIPE_API_VERSION } from '@studiq/server/lib/payment/stripe-client';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import type { Database } from '@studiq/server/types/database';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServiceClient } from '#test/integration/helpers';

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

export function resolveSandboxSecretKey(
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

export async function listStudiqMonthlyPrices(stripe: Stripe): Promise<Stripe.Price[]> {
  const prices = await stripe.prices
    .list({ limit: 100, active: true })
    .autoPagingToArray({ limit: 10_000 });
  return prices.filter(
    (price) =>
      price.type === 'recurring' &&
      price.recurring?.interval === 'month' &&
      price.lookup_key?.startsWith('studiq_'),
  );
}

export function paidPersonalPlans(plans: readonly SandboxPlan[]): SandboxPlan[] {
  return plans
    .filter((plan) => plan.scope === 'personal' && (plan.priceMonthly ?? 0) > 0)
    .toSorted((left, right) => (left.priceMonthly ?? 0) - (right.priceMonthly ?? 0));
}
