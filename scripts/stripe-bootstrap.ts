#!/usr/bin/env bun
/**
 * Idempotent Stripe sandbox bootstrap for #662.
 *
 *   bun scripts/stripe-bootstrap.ts --check   # catalog validation, no Stripe calls/writes
 *   bun scripts/stripe-bootstrap.ts           # create/update test-mode objects
 *   bun scripts/stripe-bootstrap.ts --live    # explicit live-mode run
 *
 * Creates one Product per paid plan, one monthly Price per plan keyed by
 * `studiq_<plan>_monthly`, writes the `stripe_prices` mapping and creates or
 * updates the StudiQ Billing Portal configuration.
 *
 * Secrets come from the environment (Bun loads the root `.env`). Never pass a
 * key on the command line: it would leak into shell history and process lists.
 */
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import Stripe from 'stripe';
import {
  type BootstrapPrice,
  type CatalogPlanForBootstrap,
  isProductTaxCodeConfirmed,
  resolveProductTaxCode,
  selectBootstrapPrices,
} from '@studiq/server/lib/payment/stripe-bootstrap';
import {
  bootstrapStripeCatalog,
  ensurePortalConfiguration,
} from '@studiq/server/lib/payment/stripe-bootstrap-runner';
import {
  AppEnvError,
  assertSecureSiteUrl,
  isProductionEnv,
  resolveAppEnv,
} from '@studiq/server/lib/app-env';
import { parseStripeKey } from '@studiq/server/lib/payment/stripe-key';
import { getSiteUrl } from '@studiq/server/lib/site-url';
import { createServiceClient } from '@studiq/server/lib/supabase/service';

/** Pinned in the design; the SDK ships the same literal in `ApiVersion`. */
const API_VERSION = '2026-10-28.endive';

class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapError';
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new BootstrapError(message);
}

interface Args {
  check: boolean;
  live: boolean;
}

function parseArgs(argv: string[]): Args {
  const known = new Set(['--check', '--live']);
  for (const arg of argv) {
    if (!known.has(arg))
      throw new BootstrapError(`unknown argument "${arg}" (expected --check or --live)`);
  }
  return { check: argv.includes('--check'), live: argv.includes('--live') };
}

function modeLabel(livemode: boolean): string {
  return livemode ? 'LIVE' : 'test';
}

function formatAmount(row: BootstrapPrice): string {
  const amount = (row.unitAmount / 100).toFixed(2);
  return `${amount} ${row.currency.toUpperCase()}`;
}

async function loadCatalog(): Promise<CatalogPlanForBootstrap[]> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from('subscription_plans')
    .select('key, name, price_monthly, currency, is_active, sort_order')
    .order('sort_order', { ascending: true });

  assert(!error, `could not read subscription_plans: ${error?.message ?? 'unknown error'}`);

  return (data ?? []).map((plan) => ({
    key: plan.key,
    name: plan.name,
    priceMonthly: plan.price_monthly ?? 0,
    currency: plan.currency,
    isActive: Boolean(plan.is_active),
    sortOrder: plan.sort_order ?? 0,
  }));
}

function printCheck(prices: BootstrapPrice[], taxCode: string | null): void {
  console.log('\nPlanned Stripe catalog (no network calls):\n');
  console.table(
    prices.map((price) => ({
      plan: price.planKey,
      product: price.productName,
      amount: formatAmount(price),
      lookupKey: price.lookupKey,
    })),
  );
  console.log(`\nProduct tax code (Managed Payments): ${taxCode ?? 'unset — a write run refuses'}`);
  console.log(
    `${prices.length} paid plan(s). Re-run without --check to create/update Products, Prices and the portal configuration.`,
  );
}

async function loadValidatedPrices(): Promise<BootstrapPrice[]> {
  assert(
    process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY,
    'NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required to read the catalog',
  );

  const plans = await loadCatalog();
  const { prices, errors } = selectBootstrapPrices(plans);

  if (errors.length > 0) {
    console.error('Catalog validation failed:');
    for (const error of errors) console.error(`  - ${error}`);
    throw new BootstrapError(`${errors.length} catalog problem(s); nothing was written`);
  }

  // A populated catalog may contain only free/inactive plans: that must reach
  // the stale-mapping cleanup so a plan that became free stops being sold.
  // An empty catalog means the seed did not run, so stop before writing.
  assert(plans.length > 0, 'subscription_plans is empty; run the seed first');
  return prices;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  assert(!(args.check && args.live), '--check cannot be combined with --live');

  // `--check` only reads the local catalog: no Stripe key, network call or
  // write is required. It still reports the tax-code requirement.
  if (args.check) {
    const prices = await loadValidatedPrices();
    printCheck(prices, resolveProductTaxCode());
    return;
  }

  const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
  assert(secretKey, 'STRIPE_SECRET_KEY is required (root .env or environment)');
  const parsedKey = parseStripeKey(secretKey);
  assert(
    parsedKey,
    'STRIPE_SECRET_KEY must start with sk_test_, sk_live_, rk_test_ or rk_live_ and contain a key suffix',
  );
  const { livemode } = parsedKey;

  if (args.live && !livemode) {
    throw new BootstrapError('--live requires a live (rk_live_ / sk_live_) key');
  }
  if (livemode && !args.live) {
    throw new BootstrapError('refusing a live key without --live');
  }

  // The mode must match the deployment posture: a test-mode bootstrap cannot
  // write into a production catalog, and a live key belongs only to production.
  if (isProductionEnv() && !livemode) {
    throw new BootstrapError('refusing a test-mode bootstrap with APP_ENV=production');
  }
  if (!isProductionEnv() && livemode) {
    throw new BootstrapError(
      `a live bootstrap requires APP_ENV=production (got APP_ENV=${resolveAppEnv()})`,
    );
  }

  let siteUrl = getSiteUrl();
  if (livemode) {
    try {
      siteUrl = assertSecureSiteUrl(siteUrl);
    } catch (error) {
      if (error instanceof AppEnvError) throw new BootstrapError(error.message);
      throw error;
    }
  }

  // Managed Payments is enabled for every session, in test mode too. A write
  // run without a product classification would create a catalog checkout cannot
  // use, so the code is required for both modes (`--check` stays read-only).
  const productTaxCode = resolveProductTaxCode();
  assert(
    productTaxCode,
    'STRIPE_PRODUCT_TAX_CODE is required: Managed Payments needs an eligible product tax code. Choose it in the Dashboard (Products > Tax code) and confirm it is labelled "Eligible for Managed Payments"',
  );
  // Existence is not eligibility: Stripe does not expose the eligible flag.
  assert(
    isProductTaxCodeConfirmed(),
    'STRIPE_PRODUCT_TAX_CODE_CONFIRMED=1 is required after confirming the code is labelled "Eligible for Managed Payments" in the Dashboard',
  );

  const prices = await loadValidatedPrices();

  const stripe = new Stripe(secretKey, {
    apiVersion: API_VERSION,
    maxNetworkRetries: 2,
    timeout: 20_000,
  });

  // Fail fast on a typo/nonexistent code before any write.
  try {
    await stripe.taxCodes.retrieve(productTaxCode);
  } catch {
    throw new BootstrapError(
      'STRIPE_PRODUCT_TAX_CODE could not be retrieved from Stripe; check the value (it must be a real, Managed Payments-eligible tax code)',
    );
  }

  console.log(`Bootstrapping Stripe ${modeLabel(livemode)} mode against ${siteUrl}…\n`);

  const supabase = createServiceClient();
  const { productsCreated, pricesCreated, pricesReused } = await bootstrapStripeCatalog({
    stripe,
    prices,
    livemode,
    taxCode: productTaxCode,
    onPrice: async (row, price, priceCreated) => {
      const { error } = await supabase.from('stripe_prices').upsert(
        {
          plan_key: row.planKey,
          billing_cycle: row.billingCycle,
          stripe_price_id: price.id,
          currency: row.currency.toUpperCase(),
          unit_amount: row.unitAmount,
          interval: row.interval,
          livemode,
          active: true,
          synced_at: new Date().toISOString(),
        },
        { onConflict: 'plan_key,billing_cycle,livemode' },
      );
      assert(!error, `stripe_prices upsert failed for ${row.planKey}: ${error?.message}`);

      console.log(
        `${row.planKey.padEnd(8)} ${formatAmount(row).padStart(10)}  ${row.lookupKey.padEnd(22)} ${price.id}${priceCreated ? ' (new)' : ''}`,
      );
    },
  });

  const activePlans = new Set(prices.map((row) => row.planKey));
  const { data: mappedRows, error: mappedError } = await supabase
    .from('stripe_prices')
    .select('plan_key')
    .eq('livemode', livemode);
  assert(!mappedError, `could not read stripe_prices: ${mappedError?.message}`);

  const stalePlans = [
    ...new Set(
      (mappedRows ?? []).map((row) => row.plan_key).filter((planKey) => !activePlans.has(planKey)),
    ),
  ];

  if (stalePlans.length > 0) {
    const { error } = await supabase
      .from('stripe_prices')
      .update({ active: false })
      .eq('livemode', livemode)
      .in('plan_key', stalePlans);
    assert(!error, `could not deactivate stale prices: ${error?.message}`);
    console.log(`\nDeactivated ${stalePlans.length} stale mapping(s): ${stalePlans.join(', ')}`);
  }

  const portal = await ensurePortalConfiguration(stripe, livemode, siteUrl);

  console.log(
    `\nBootstrap complete (${modeLabel(livemode)}): ${prices.length} plans, ` +
      `${productsCreated} product(s) and ${pricesCreated} price(s) created, ` +
      `${pricesReused} price(s) reused.`,
  );
  console.log(`Portal configuration ${portal.created ? 'created' : 'updated'}: ${portal.id}`);
  console.log('\nAdd to .env:');
  console.log(`STRIPE_PORTAL_CONFIGURATION_ID=${portal.id}`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\nStripe bootstrap failed: ${message}`);
  process.exit(1);
});
