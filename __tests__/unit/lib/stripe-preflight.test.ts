import {
  type PreflightPlan,
  type PreflightPriceRow,
  type PreflightStripePrice,
  validatePortalConfiguration,
  validatePriceMap,
  validateStripePrices,
} from '@studiq/server/lib/payment/stripe-preflight';
import { describe, expect, it } from 'vitest';
import { requiredValue } from '#test/mocks/recorded';

const plans: PreflightPlan[] = [
  { key: 'plus', priceMonthly: 999, currency: 'PLN', isActive: true },
  { key: 'hub', priceMonthly: 29900, currency: 'PLN', isActive: true },
  { key: 'free', priceMonthly: 0, currency: 'PLN', isActive: true },
];

function row(overrides: Partial<PreflightPriceRow> = {}): PreflightPriceRow {
  return {
    planKey: 'plus',
    billingCycle: 'monthly',
    stripePriceId: 'price_plus',
    currency: 'PLN',
    unitAmount: 999,
    interval: 'month',
    livemode: true,
    active: true,
    ...overrides,
  };
}

const hubRow = row({
  planKey: 'hub',
  stripePriceId: 'price_hub',
  unitAmount: 29900,
});

describe('validatePriceMap', () => {
  it('accepts a complete live mapping and ignores free plans', () => {
    expect(
      validatePriceMap({
        plans,
        rows: [row(), hubRow],
        livemode: true,
        production: true,
      }),
    ).toEqual([]);
  });

  it('reports a missing monthly mapping', () => {
    expect(validatePriceMap({ plans, rows: [row()], livemode: true, production: false })).toEqual([
      'hub: no stripe_prices row for the monthly cycle',
    ]);
  });

  it('reports an inactive mapping', () => {
    expect(
      validatePriceMap({
        plans,
        rows: [row(), { ...hubRow, active: false }],
        livemode: true,
        production: false,
      }),
    ).toEqual(['hub: the monthly mapping is inactive']);
  });

  it('reports amount, currency and interval drift', () => {
    const issues = validatePriceMap({
      plans,
      rows: [row(), { ...hubRow, unitAmount: 1999, currency: 'EUR', interval: 'year' }],
      livemode: true,
      production: false,
    });

    expect(issues).toEqual([
      'hub: mapping currency EUR != catalog PLN',
      'hub: mapping amount 1999 != catalog 29900',
      'hub: mapping interval year != month',
    ]);
  });

  it('reports a mapping in the wrong mode', () => {
    expect(
      validatePriceMap({
        plans,
        rows: [row(), { ...hubRow, livemode: false }],
        livemode: true,
        production: false,
      }),
    ).toEqual(['hub: mapping livemode=false does not match the key mode true']);
  });

  it('reports stale active rows for plans outside the paid catalog', () => {
    expect(
      validatePriceMap({
        plans,
        rows: [row(), hubRow, row({ planKey: 'legacy', stripePriceId: 'price_legacy' })],
        livemode: true,
        production: false,
      }),
    ).toEqual(['legacy: active mapping has no active paid catalog plan']);
  });

  it('refuses active test-mode rows in production', () => {
    expect(
      validatePriceMap({
        plans,
        rows: [
          row(),
          hubRow,
          row({
            planKey: 'hub',
            billingCycle: 'yearly',
            livemode: false,
            unitAmount: 29900,
          }),
        ],
        livemode: true,
        production: true,
      }),
    ).toEqual(['1 active test-mode mapping(s) remain in production: hub']);
  });

  it('reports an empty paid catalog', () => {
    expect(
      validatePriceMap({
        plans: [requiredValue(plans[2], 'the base plan')],
        rows: [],
        livemode: true,
        production: false,
      }),
    ).toEqual(['the catalog has no active paid plans; run the seed/catalog update first']);
  });
});

describe('validatePortalConfiguration', () => {
  it('accepts an active configuration in the key mode', () => {
    expect(validatePortalConfiguration({ active: true, livemode: true }, true)).toEqual([]);
  });

  it('reports an inactive configuration', () => {
    expect(validatePortalConfiguration({ active: false, livemode: true }, true)).toEqual([
      'the Billing Portal configuration is not active',
    ]);
  });

  it('reports a mode mismatch', () => {
    expect(validatePortalConfiguration({ active: true, livemode: false }, true)).toEqual([
      'the Billing Portal configuration livemode=false does not match the key mode true',
    ]);
  });
});

const check = (stripePrice: PreflightStripePrice, rows = [row()]) =>
  validateStripePrices({
    rows,
    prices: new Map([['price_plus', stripePrice]]),
    livemode: true,
  });

describe('validateStripePrices', () => {
  const price = {
    active: true,
    currency: 'pln',
    unit_amount: 999,
    recurring: { interval: 'month', interval_count: 1 },
    tax_behavior: 'inclusive',
  };
  it('accepts the Price the bootstrap creates', () => {
    expect(check(price)).toEqual([]);
  });

  it.each([
    [{ active: false }, 'active is false, expected true'],
    [{ currency: 'eur' }, 'currency is EUR, expected PLN'],
    [{ unit_amount: 1 }, 'amount is 1, expected 999'],
    [{ unit_amount: null }, 'amount is null, expected 999'],
    [{ recurring: null }, 'interval is one-off, expected 1 month'],
    [
      { recurring: { interval: 'year', interval_count: 1 } },
      'interval is 1 year, expected 1 month',
    ],
    [
      { recurring: { interval: 'month', interval_count: 3 } },
      'interval is 3 month, expected 1 month',
    ],
    [{ tax_behavior: 'exclusive' }, 'tax_behavior is exclusive, expected inclusive'],
  ])('reports a Price that differs: %o', (override, problem) => {
    expect(check({ ...price, ...override })).toEqual([`plus: Stripe Price ${problem}`]);
  });

  it('reports a mapping whose Price could not be read', () => {
    expect(check(price, [row({ stripePriceId: 'price_gone' })])).toEqual([
      'plus: Stripe Price price_gone could not be read',
    ]);
  });

  it('skips inactive mappings and the other mode', () => {
    const rows = [
      row({ stripePriceId: 'price_gone', active: false }),
      row({ stripePriceId: 'price_gone', livemode: false }),
    ];

    expect(check(price, rows)).toEqual([]);
  });
});
