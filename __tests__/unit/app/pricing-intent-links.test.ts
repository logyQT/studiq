import type { PlanInfo } from '@studiq/server/services/subscription-plan.service';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { PricingPageClient } from '@/app/(frontend)/pricing/_components/pricing-page-client';
import pl from '@/i18n/messages/pl.json';

const state = vi.hoisted(() => ({
  plans: [] as PlanInfo[],
  user: null as Record<string, unknown> | null,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams({ audience: 'individual' }),
}));
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: state.user }),
}));
vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({ activeOrg: null }),
}));
vi.mock('@/hooks/use-api', () => ({
  useApiQuery: ({ url, enabled }: { url: string; enabled?: boolean }) => {
    if (enabled === false) return { data: undefined, isSuccess: false, isError: false };
    if (url === '/api/v1/subscription-plans') {
      return { data: state.plans, isLoading: false, isError: false };
    }
    return { data: undefined, isSuccess: false, isError: false };
  },
}));

function plan(key: string, priceMonthly: number): PlanInfo {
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
    scope: 'personal',
    visibility: 'public',
    billingMode: 'stripe',
    salesChannels: ['individual'],
    selfServe: true,
    seatEligible: false,
  };
}

describe('pricing page CTA sign-up intents (#1192)', () => {
  it('sends the closing band to start-learning and each row to its plan key', () => {
    state.plans = [plan('free', 0), plan('plus', 1900)];
    state.user = null;

    const html = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'pl', messages: pl, timeZone: 'UTC' },
        createElement(PricingPageClient, { initialPlans: state.plans }),
      ),
    );

    expect(html).toContain('href="/register?intent=start-learning"');
    expect(html).toContain('href="/register?intent=plan%3Aplus"');
  });
});
