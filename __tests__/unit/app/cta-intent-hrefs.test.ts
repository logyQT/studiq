import type { PlanInfo } from '@studiq/server/services/subscription-plan.service';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CtaBanner } from '@/components/marketing/cta-banner';
import { Hero } from '@/components/marketing/hero';
import { Pricing } from '@/components/marketing/pricing';
import { PlanAction } from '@/components/pricing/plan-action';
import pl from '@/i18n/messages/pl.json';

function plan(key: string, scope: string, priceMonthly = 0): PlanInfo {
  return {
    id: `plan-${key}`,
    key,
    name: `StudiQ ${key}`,
    description: null,
    priceMonthly,
    priceYearly: 0,
    currency: 'PLN',
    features: [],
    limits: {},
    sources: [],
    sortOrder: 1,
    isActive: true,
    scope,
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
    selfServe: true,
    seatEligible: false,
  };
}

const personal = [plan('free', 'personal'), plan('plus', 'personal', 1900)];
const organization = [plan('launch', 'organization')];

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: ({ url }: { url: string }) => ({
    data: url.includes('scope=personal')
      ? personal
      : url.includes('scope=organization')
        ? organization
        : undefined,
    isLoading: false,
    isError: false,
  }),
}));

function render(child: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'pl', messages: pl, timeZone: 'UTC' }, child),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CTA sign-up intent hrefs (#1192)', () => {
  it('sends the hero and closing band to start-learning', () => {
    expect(render(createElement(Hero))).toContain('href="/register?intent=start-learning"');
    expect(render(createElement(CtaBanner))).toContain('href="/register?intent=start-learning"');
  });

  it('sends the landing Free and Plus tiles to their own plan keys', () => {
    const html = render(createElement(Pricing));

    expect(html).toContain('href="/register?intent=free-plan"');
    expect(html).toContain('href="/register?intent=premium-plan"');
  });

  it('sends a personal plan row to plan:<key> and an organization row to university-plan', () => {
    expect(
      render(
        createElement(PlanAction, {
          plan: plan('plus', 'personal', 1900),
          action: 'register',
          billingHref: '/app/billing',
        }),
      ),
    ).toContain('href="/register?intent=plan%3Aplus"');

    expect(
      render(
        createElement(PlanAction, {
          plan: plan('launch', 'organization'),
          action: 'register',
          billingHref: '/manage/billing',
        }),
      ),
    ).toContain('href="/register?intent=university-plan"');
  });
});
