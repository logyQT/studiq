'use client';

import { Alert, AlertDescription, CardDescription, CardHeader, CardTitle } from '@studiq/ui';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, type ReactNode } from 'react';
import { PageHeading } from '@/components/shared/page-heading';

/** Page frame heading for every billing dashboard (student, educator, organization). */
export function BillingPageShell({ children }: { children: ReactNode }) {
  const t = useTranslations('BillingPage');

  return (
    <div className="max-w-2xl space-y-6">
      <PageHeading title={t('title')} subtitle={t('subtitle')} />
      {/* A hosted Checkout the customer left without paying changes nothing;
          the provider returns here with `?checkout=canceled`. */}
      <Suspense fallback={null}>
        <CheckoutCanceledNotice />
      </Suspense>
      {children}
    </div>
  );
}

function CheckoutCanceledNotice() {
  const t = useTranslations('BillingPage');
  const searchParams = useSearchParams();

  if (searchParams.get('checkout') !== 'canceled') return null;

  return (
    // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- the shared Alert owns the visual frame; a bare <output> would lose it.
    <Alert role="status">
      <AlertDescription>{t('checkout_canceled')}</AlertDescription>
    </Alert>
  );
}

interface CurrentPlanCardHeaderProps {
  description: ReactNode;
  /** Plan badge on the right, or its loading placeholder. */
  badge?: ReactNode;
}

/** "Current plan" card header; the card body differs per dashboard. */
export function CurrentPlanCardHeader({ description, badge }: CurrentPlanCardHeaderProps) {
  const t = useTranslations('BillingPage');

  return (
    <CardHeader>
      <div className="flex items-center justify-between">
        <div>
          <CardTitle>{t('current_plan')}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
        {badge}
      </div>
    </CardHeader>
  );
}
