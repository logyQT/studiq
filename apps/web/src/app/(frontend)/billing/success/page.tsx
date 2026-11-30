'use client';

import type { BillingSubscriptionView } from '@studiq/server/services/billing.service';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import type { OrgMembership } from '@/hooks/use-orgs';
import { apiGet, apiPost } from '@/lib/api';
import { pollBillingActivation } from '@/lib/billing-success';
import { activatedPlanLabel } from '@/lib/billing-subscription';
import { invalidateAuthority } from '@/lib/query-cache';

type SuccessState =
  'processing' | 'activated' | 'timeout' | 'redirecting' | 'refunded' | 'refund_failed';

/**
 * The area is permission-derived and the purchase may have changed the plan, role
 * profile or seat behind it, so every redirect goes through the neutral landing,
 * which answers after the authority caches are dropped.
 */
const DASHBOARD_PATH = '/dashboard';

/**
 * Post-checkout landing page (#662 §5.6 / X6).
 *
 * The webhook is authoritative, but the browser usually arrives before Stripe
 * delivers it. We switch to the purchased organization (when the success URL
 * names one), reconcile once to verify ownership and reuse the idempotent
 * activation path, then poll the shared read model for up to ~15 s.
 *
 * The mock checkout (`?redirect=auto`, no `session_id`) drops the authority
 * caches and keeps the old 3-second dashboard redirect.
 */
function BillingSuccessContent() {
  const t = useTranslations('BillingSuccessPage');
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const { isLoading: isAuthLoading } = useAuth();

  const sessionId = searchParams.get('session_id')?.trim() || null;
  const purchasedPlanKey = searchParams.get('plan_id')?.trim() || null;
  const orgId = searchParams.get('org_id')?.trim() || null;
  // A plan upgrade returns with `kind=plan_change`; the page names the plan
  // change instead of a new subscription.
  const isPlanChange = searchParams.get('kind')?.trim() === 'plan_change';
  // A personal plan change by a caller with an active organization must
  // reconcile the own subscription; the gateway puts the literal in the URL.
  const personalScope = searchParams.get('scope')?.trim() === 'personal';

  const [state, setState] = useState<SuccessState>(sessionId ? 'processing' : 'redirecting');
  const [subscription, setSubscription] = useState<BillingSubscriptionView | null>(null);

  useEffect(() => {
    // `useAuth` starts as `null`; without this gate the effect re-runs when the
    // real account type arrives and reconciles/polls a second time.
    if (isAuthLoading) return () => {};

    if (!sessionId) {
      // A mock checkout stays in the SPA and returns here, so nothing else
      // drops the pre-purchase authority caches before the redirect — without
      // this the dashboard renders the old entitlement set and plan badge.
      invalidateAuthority(queryClient);
      const timer = setTimeout(() => router.push(DASHBOARD_PATH), 3_000);
      return () => clearTimeout(timer);
    }

    let cancelled = false;
    let sleepTimer: ReturnType<typeof setTimeout> | undefined;

    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        sleepTimer = setTimeout(resolve, ms);
      });

    const run = async () => {
      setState('processing');

      // An organization checkout can target a non-active org. Switch to it so
      // the authenticated reconcile and the read-model poll both see that org;
      // the switch endpoint re-checks membership and sets the cookie.
      if (orgId) {
        try {
          await apiPost('/api/v1/me/orgs/switch', { orgId });
          // Match `useOrgs`: flip the cached active flag before the refetch so
          // org-scoped keys re-resolve on this tick, then refresh the list.
          queryClient.setQueryData<OrgMembership[]>(['orgs'], (previous) =>
            previous?.map((org) => ({ ...org, isActive: org.id === orgId })),
          );
          void queryClient.invalidateQueries({ queryKey: ['orgs'] });
        } catch {
          // Reconcile will refuse a foreign org; fall through to its error path.
        }
      }

      let reconciled = null as { refunded?: boolean; refundFailed?: boolean } | null;

      const result = await pollBillingActivation({
        reconcile: async () => {
          reconciled = await apiPost<{ refunded?: boolean; refundFailed?: boolean }>(
            '/api/v1/billing/reconcile',
            { sessionId, ...(personalScope ? { scope: 'personal' as const } : {}) },
          );
          return reconciled;
        },
        readSubscription: () => apiGet<BillingSubscriptionView>('/api/v1/billing/subscription'),
        expectedPlanKey: purchasedPlanKey,
        sleep,
        isCancelled: () => cancelled,
        invalidateAuthority: () => invalidateAuthority(queryClient),
      });

      if (result.state === 'cancelled') return;
      if (result.state === 'activated') {
        setSubscription(result.subscription);
        setState('activated');
        return;
      }

      // A refunded change is a definite outcome, not a slow webhook: say so
      // instead of asking the customer to refresh a payment that went back.
      if (reconciled?.refunded) {
        setState('refunded');
        return;
      }
      if (reconciled?.refundFailed) {
        setState('refund_failed');
        return;
      }

      setState('timeout');
    };

    void run();

    return () => {
      cancelled = true;
      if (sleepTimer !== undefined) clearTimeout(sleepTimer);
    };
  }, [sessionId, orgId, isAuthLoading, router, purchasedPlanKey, personalScope, queryClient]);

  if (isAuthLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const isProcessing = state === 'processing';
  const isActivated = state === 'activated';
  const isTimeout = state === 'timeout';
  const isRefunded = state === 'refunded';
  const isRefundFailed = state === 'refund_failed';
  const isDone = isActivated || state === 'redirecting';
  // The effective plan may be a seat plan; confirm the plan Stripe bills. If
  // the catalogue name is unavailable, use the plan-neutral description.
  const activatedPlanName = activatedPlanLabel(subscription);

  const title = isProcessing
    ? isPlanChange
      ? t('plan_processing_title')
      : t('processing_title')
    : isTimeout
      ? isPlanChange
        ? t('plan_timeout_title')
        : t('timeout_title')
      : isRefunded
        ? t('refunded_title')
        : isRefundFailed
          ? t('refund_failed_title')
          : isActivated
            ? isPlanChange
              ? t('plan_activated_title')
              : t('activated_title')
            : t('title');

  const description = isProcessing
    ? isPlanChange
      ? t('plan_processing_description')
      : t('processing_description')
    : isTimeout
      ? isPlanChange
        ? t('plan_timeout_description')
        : t('timeout_description')
      : isRefunded
        ? t('refunded_description')
        : isRefundFailed
          ? t('refund_failed_description')
          : isActivated
            ? isPlanChange
              ? t('plan_activated_description')
              : activatedPlanName
                ? t('activated_description', { plan: activatedPlanName })
                : t('description')
            : t('description');

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <div
            className={`mx-auto rounded-full p-3 w-fit mb-4 ${
              isDone ? 'bg-green-100 dark:bg-green-900/30' : 'bg-muted'
            }`}
          >
            {isDone ? (
              <CheckCircle className="size-10 text-green-600" />
            ) : isRefundFailed ? (
              <XCircle className="size-10 text-destructive" />
            ) : isTimeout || isRefunded ? (
              <RefreshCw className="size-10 text-muted-foreground" />
            ) : (
              <Loader2 className="size-10 animate-spin text-muted-foreground" />
            )}
          </div>
          <CardTitle className="text-2xl">{title}</CardTitle>
          <p className="text-muted-foreground mt-2">{description}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          {state === 'redirecting' && (
            <p className="text-sm text-muted-foreground">{t('redirecting')}</p>
          )}

          {isTimeout && (
            <Button variant="outline" className="w-full" onClick={() => window.location.reload()}>
              <RefreshCw className="size-4 mr-2" />
              {t('refresh')}
            </Button>
          )}

          <Button
            className="w-full"
            disabled={isProcessing}
            onClick={() => router.push(DASHBOARD_PATH)}
          >
            {t('go_dashboard')} <ArrowRight className="size-4 ml-2" />
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

export default function BillingSuccessPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center p-4">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <BillingSuccessContent />
    </Suspense>
  );
}
