import { dbRows } from '@studiq/server/lib/supabase/rows';
// eslint-disable-next-line import/no-named-as-default -- stripe's default export is the Stripe class; the rule sees the `Stripe` namespace.
import type Stripe from 'stripe';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createSandboxService,
  createSandboxStripe,
  ensureSandboxCatalog,
  listActiveProducts,
  listStudiqMonthlyPrices,
  SANDBOX_SKIP_REASON,
  type SandboxCatalog,
  sandboxEnabled,
  sandboxSecretKey,
} from '#test/stripe/sandbox';

/**
 * The account invariant (#1636).
 *
 * A sandbox account drifts: an old plan leaves a Product behind, a Price
 * rotation leaves an active row, or someone creates a product by hand. The
 * suite then proves the wrong thing or charges the wrong amount. Every run
 * therefore compares the *whole* active catalog in Stripe with
 * `subscription_plans`, not only the plans it happens to use.
 */
describe.skipIf(!sandboxEnabled)(`Stripe sandbox account (${SANDBOX_SKIP_REASON})`, () => {
  let stripe: Stripe;
  let catalog: SandboxCatalog;

  beforeAll(async () => {
    // `sandboxEnabled` is true only for a full test-mode secret key.
    stripe = createSandboxStripe(sandboxSecretKey!);
    catalog = await ensureSandboxCatalog({
      stripe,
      service: createSandboxService(),
      taxCode: process.env.STRIPE_PRODUCT_TAX_CODE?.trim() || null,
    });
  }, 120_000);

  it('holds exactly one active Product per catalog plan', async () => {
    const products = await listActiveProducts(stripe);
    const expectedKeys = catalog.rows.map((row) => row.planKey).toSorted();
    const productKeys = products.map((product) => product.metadata.studiq_plan_key).toSorted();

    // An extra active Product is drift even when this suite never buys it: the
    // account must describe the catalog and nothing else.
    expect(products).toHaveLength(catalog.rows.length);
    expect(productKeys).toEqual(expectedKeys);
    expect(products.every((product) => !product.livemode)).toBe(true);
  });

  it('holds one monthly PLN Price per plan by lookup key', async () => {
    const [products, prices] = await Promise.all([
      listActiveProducts(stripe),
      listStudiqMonthlyPrices(stripe),
    ]);
    const productByPlan = new Map(
      products.map((product) => [product.metadata.studiq_plan_key, product]),
    );
    const lookupKeys = prices.map((price) => price.lookup_key);

    expect(prices).toHaveLength(catalog.rows.length);
    expect(new Set(lookupKeys).size).toBe(lookupKeys.length);

    for (const row of catalog.rows) {
      const price = prices.find((candidate) => candidate.lookup_key === row.lookupKey);
      expect(price, `missing price for ${row.planKey}`).toBeDefined();
      expect(price!.currency).toBe(row.currency);
      expect(price!.unit_amount).toBe(row.unitAmount);
      expect(price!.recurring?.interval).toBe('month');
      expect(price!.recurring?.interval_count).toBe(1);
      expect(price!.tax_behavior).toBe('inclusive');
      expect(price!.product).toBe(productByPlan.get(row.planKey)?.id);
      expect(price!.livemode).toBe(false);
    }
  });

  it('mirrors the account in stripe_prices', async () => {
    const service = createSandboxService();
    const { data, error } = await service
      .from('stripe_prices')
      .select('plan_key, billing_cycle, stripe_price_id, currency, unit_amount, active, livemode')
      .eq('livemode', false)
      .eq('active', true);
    if (error) throw new Error(`stripe_prices: ${error.message}`);

    const rows = dbRows(data);
    expect(rows.map((row) => row.plan_key).toSorted()).toEqual(
      catalog.rows.map((row) => row.planKey).toSorted(),
    );

    for (const row of rows) {
      const catalogRow = catalog.rows.find((candidate) => candidate.planKey === row.plan_key);
      expect(catalogRow, `unexpected mapping for ${row.plan_key}`).toBeDefined();
      expect(row.billing_cycle).toBe('monthly');
      expect(row.currency).toBe('PLN');
      expect(row.unit_amount).toBe(catalogRow!.unitAmount);
      expect(row.stripe_price_id).toBe(catalog.priceByPlan.get(row.plan_key));
    }
  });

  it('reuses every Product and Price on a second bootstrap', async () => {
    const second = await ensureSandboxCatalog({
      stripe,
      service: createSandboxService(),
      taxCode: process.env.STRIPE_PRODUCT_TAX_CODE?.trim() || null,
    });

    // The write is idempotent by lookup key: a rerun must not add a row of
    // history to a shared account, and a rotated Price would break every live
    // subscription's mapping.
    expect(second.productsCreated).toBe(0);
    expect(second.pricesCreated).toBe(0);
    expect(second.pricesReused).toBe(catalog.rows.length);
  });
});
