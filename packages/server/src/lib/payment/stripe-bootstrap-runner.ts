// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import {
  BOOTSTRAP_TAX_BEHAVIOR,
  type BootstrapPrice,
  portalParams,
  priceMatches,
  productUpdateFor,
} from '@studiq/server/lib/payment/stripe-bootstrap';

/**
 * The network half of the catalog bootstrap, shared by
 * `scripts/stripe-bootstrap.ts` and the dedicated Stripe sandbox suite
 * (#1636). The pure planning rules stay in `stripe-bootstrap.ts`, so `--check`
 * and unit tests never touch Stripe.
 *
 * Every write is idempotent: a Product is found by its `studiq_plan_key`
 * metadata and a Price by its lookup key. A Price is created only when the
 * lookup key is missing or names a Price that no longer matches the catalog.
 */

export interface BootstrapProductResult {
  product: Stripe.Product;
  created: boolean;
}

export interface BootstrapPriceResult {
  price: Stripe.Price;
  created: boolean;
}

export interface BootstrapCatalogInput {
  stripe: Stripe;
  prices: readonly BootstrapPrice[];
  livemode: boolean;
  taxCode: string | null;
  /** Called once per plan with the Price that now answers its lookup key. */
  onPrice?: (row: BootstrapPrice, price: Stripe.Price, created: boolean) => Promise<void> | void;
}

export interface BootstrapCatalogResult {
  productsCreated: number;
  pricesCreated: number;
  pricesReused: number;
}

/** Active Products keyed by the plan they sell; the first row for a key wins. */
export async function loadPlanProducts(stripe: Stripe): Promise<Map<string, Stripe.Product>> {
  const cache = new Map<string, Stripe.Product>();
  for await (const product of stripe.products.list({ limit: 100, active: true })) {
    const planKey = product.metadata.studiq_plan_key;
    if (planKey && !cache.has(planKey)) cache.set(planKey, product);
  }
  return cache;
}

export async function ensureProduct(
  stripe: Stripe,
  row: BootstrapPrice,
  cache: Map<string, Stripe.Product>,
  taxCode: string | null,
): Promise<BootstrapProductResult> {
  const existing = cache.get(row.planKey);
  if (existing) {
    const update = productUpdateFor(existing, row, taxCode);
    if (!update) return { product: existing, created: false };

    const updated = await stripe.products.update(existing.id, update);
    cache.set(row.planKey, updated);
    return { product: updated, created: false };
  }

  const product = await stripe.products.create({
    name: row.productName,
    metadata: { studiq_plan_key: row.planKey },
    ...(taxCode ? { tax_code: taxCode } : {}),
  });
  cache.set(row.planKey, product);
  return { product, created: true };
}

export async function ensurePrice(
  stripe: Stripe,
  row: BootstrapPrice,
  productId: string,
  livemode: boolean,
): Promise<BootstrapPriceResult> {
  const existing = await stripe.prices.list({
    lookup_keys: [row.lookupKey],
    active: true,
    limit: 1,
  });
  const current = existing.data[0];
  if (current && priceMatches(current, row, productId)) {
    return { price: current, created: false };
  }

  const price = await stripe.prices.create(
    {
      product: productId,
      currency: row.currency,
      unit_amount: row.unitAmount,
      recurring: { interval: row.interval },
      tax_behavior: BOOTSTRAP_TAX_BEHAVIOR,
      lookup_key: row.lookupKey,
      transfer_lookup_key: true,
      nickname: `${row.productName} — monthly`,
      metadata: {
        studiq_plan_key: row.planKey,
        studiq_billing_cycle: row.billingCycle,
      },
    },
    {
      idempotencyKey: `studiq-bootstrap-price:${livemode ? 'live' : 'test'}:${row.planKey}:${row.unitAmount}:${row.currency}:${current?.id ?? 'no-current-price'}`,
    },
  );

  return { price, created: true };
}

/**
 * Create or refresh every Product and monthly Price the catalog names. The
 * caller owns the database mapping and the stale-mapping cleanup.
 */
export async function bootstrapStripeCatalog(
  input: BootstrapCatalogInput,
): Promise<BootstrapCatalogResult> {
  const products = await loadPlanProducts(input.stripe);
  let productsCreated = 0;
  let pricesCreated = 0;
  let pricesReused = 0;

  for (const row of input.prices) {
    const { product, created: productCreated } = await ensureProduct(
      input.stripe,
      row,
      products,
      input.taxCode,
    );
    if (productCreated) productsCreated += 1;

    const { price, created: priceCreated } = await ensurePrice(
      input.stripe,
      row,
      product.id,
      input.livemode,
    );
    if (priceCreated) pricesCreated += 1;
    else pricesReused += 1;

    await input.onPrice?.(row, price, priceCreated);
  }

  return { productsCreated, pricesCreated, pricesReused };
}

export async function ensurePortalConfiguration(
  stripe: Stripe,
  livemode: boolean,
  siteUrl: string,
): Promise<{ id: string; created: boolean }> {
  let existing: Stripe.BillingPortal.Configuration | undefined;
  for await (const configuration of stripe.billingPortal.configurations.list({ limit: 100 })) {
    if (
      configuration.active &&
      configuration.livemode === livemode &&
      (configuration.name === 'StudiQ' || configuration.metadata?.studiq_managed === 'true')
    ) {
      existing = configuration;
      break;
    }
  }

  if (existing) {
    const updated = await stripe.billingPortal.configurations.update(
      existing.id,
      portalParams(livemode, siteUrl),
    );
    return { id: updated.id, created: false };
  }

  const created = await stripe.billingPortal.configurations.create(portalParams(livemode, siteUrl));
  return { id: created.id, created: true };
}
