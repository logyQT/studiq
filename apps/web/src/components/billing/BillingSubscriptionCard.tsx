'use client';

import { AccountType } from '@studiq/authz';
import type { ChangePlanResult } from '@studiq/server/lib/payment/payment-gateway';
import type { BillingSubscriptionView } from '@studiq/server/services/billing.service';
import type { PlanInfo } from '@studiq/server/services/subscription-plan.service';
import { Button, Card, CardContent, CardHeader, CardTitle, Separator } from '@studiq/ui';
import { CreditCard, ExternalLink, Loader2, RefreshCw, Undo2, XCircle } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  alternativePlans,
  billingCardRequest,
  billingStatusKey,
  hasProviderActions,
  invoiceHref,
  noActionsMessageKey,
  periodRow,
  planChangeFeedback,
  previewPlanChange,
  scheduledCancellationDate,
  submitCancellation,
  withCancellationOverride,
} from '@/lib/billing-subscription';
import { apiGet, apiPost, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/datetime';
import {
  PlanChangeDialog,
  type PlanChangePreviewState,
} from '@/components/billing/plan-change-dialog';

interface BillingSubscriptionCardProps {
  subscription: BillingSubscriptionView | undefined;
  isError?: boolean;
  onRetry?: () => void;
  plans: PlanInfo[] | undefined;
  accountType: AccountType;
  /** Personal surface (`/app/billing`, `/edu/billing`): act on the caller's own row. */
  personal?: boolean;
  /** Re-read the shared model (and the plan) after a provider action. */
  onChanged: () => void;
}

/** The webhook usually lands within a second; nudge the read model once more. */
const APPLIED_REFRESH_MS = 2_500;

/**
 * Provider actions shared by the three billing dashboards (#662 §7.4).
 *
 * Every action hits an authenticated endpoint that resolves the owner from the
 * request context; nothing here decides who owns the subscription. On a
 * personal surface (`personal`) the request names `scope: 'personal'`, so the
 * endpoint selects the caller's own row instead of the active org's. The read
 * model is re-fetched after a mutation, and the plan itself only changes when
 * the webhook arrives.
 *
 * This card deliberately renders **no Badge**: the billing QA specs resolve the
 * status badge with a single-element text matcher on the surrounding plan card,
 * where the plan union badge is marked `data-plan-union` and the status badge is
 * the generic `data-slot="badge"` without it.
 */
export function BillingSubscriptionCard({
  subscription,
  isError = false,
  onRetry,
  plans,
  accountType,
  personal = false,
  onChanged,
}: BillingSubscriptionCardProps) {
  const t = useTranslations('BillingPage');
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [pendingPlanKey, setPendingPlanKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<PlanChangePreviewState | null>(null);
  const [applying, setApplying] = useState(false);
  /** Stripe's cancel flag before the webhook writes the mirror. */
  const [cancellationOverride, setCancellationOverride] = useState<boolean | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      if (refreshTimer.current !== undefined) clearTimeout(refreshTimer.current);
    },
    [],
  );

  // The override exists only to cover the webhook lag: once a refetched view
  // agrees with it, the server is authoritative again.
  useEffect(() => {
    if (cancellationOverride !== null && subscription?.cancelAtPeriodEnd === cancellationOverride) {
      setCancellationOverride(null);
    }
  }, [cancellationOverride, subscription?.cancelAtPeriodEnd]);

  if (isError) {
    return (
      <Card>
        <CardContent className="space-y-3 py-6 text-sm">
          <p className="text-destructive">{t('load_failed')}</p>
          {onRetry && (
            <Button variant="outline" size="sm" onClick={onRetry}>
              <RefreshCw className="size-4 mr-2" />
              {t('retry')}
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  if (!subscription) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-8">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const view = withCancellationOverride(subscription, cancellationOverride);
  const statusKey = billingStatusKey(view.status);
  const statusLabel = statusKey ? t(statusKey) : view.status;
  const period = periodRow(view);
  const cancellationDate = scheduledCancellationDate(view);
  const planName = (key: string) => plans?.find((plan) => plan.key === key)?.name ?? key;
  const catalogueName = (key: string | null | undefined) =>
    key ? (plans?.find((plan) => plan.key === key)?.name ?? null) : null;
  const currentPlanName =
    catalogueName(view.billedPlanKey) ??
    view.billedPlanName ??
    catalogueName(view.planKey) ??
    view.planName ??
    view.billedPlanKey ??
    view.planKey;
  const targetPlanKey =
    preview?.status === 'ready' ? preview.preview.targetPlanKey : pendingPlanKey;
  const targetPlanName = targetPlanKey ? planName(targetPlanKey) : '';
  const replacedPlanKey =
    preview?.status === 'ready'
      ? (preview.preview.replacesPendingPlanKey ?? view.pendingPlanKey)
      : view.pendingPlanKey;
  const replacedPlanName = replacedPlanKey ? planName(replacedPlanKey) : '';
  const actions = hasProviderActions(view);
  const alternatives = alternativePlans(plans, view, accountType);

  const fmt = (value: number, currency: string) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency }).format(value / 100);

  function scheduleRefresh() {
    if (refreshTimer.current !== undefined) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(onChanged, APPLIED_REFRESH_MS);
  }

  async function openPortal() {
    setBusy('portal');
    try {
      const request = billingCardRequest({ type: 'portal', locale }, personal);
      const { url } = await apiGet<{ url: string }>(request.url);
      window.location.href = url;
    } catch (error) {
      toast.error(
        error instanceof ApiError && error.status === 404
          ? t('no_billing_account')
          : t('portal_failed'),
      );
    } finally {
      setBusy(null);
    }
  }

  async function toggleCancellation() {
    const cancel = !view.cancelAtPeriodEnd;
    setBusy('cancel');
    try {
      const result = await submitCancellation({
        cancel,
        personal,
        effects: {
          onCancelAtPeriodEnd: setCancellationOverride,
          onChanged,
          scheduleRefresh,
        },
      });
      toast.success(result.cancelAtPeriodEnd ? t('cancel_success') : t('resume_success'));
    } catch {
      toast.error(t('cancel_failed'));
    } finally {
      setBusy(null);
    }
  }

  async function keepCurrentPlan() {
    setBusy('keep');
    try {
      const request = billingCardRequest({ type: 'release' }, personal);
      const result = await apiPost<{ released: boolean }>(request.url, request.body);
      if (result.released) {
        toast.success(t('keep_current_plan_success'));
      } else {
        // No provider schedule to release (an unpaid upgrade waiting for
        // payment). Refresh anyway: the webhook may already have cleared it.
        toast.info(t('keep_current_plan_none'));
      }
      setPendingPlanKey(null);
      setPreview(null);
      onChanged();
    } catch {
      toast.error(t('keep_current_plan_failed'));
    } finally {
      setBusy(null);
    }
  }

  async function openPlanChange(planKey: string) {
    setPendingPlanKey(planKey);
    setPreview({ status: 'loading' });
    try {
      setPreview({ status: 'ready', preview: await previewPlanChange(planKey, personal) });
    } catch {
      setPreview({ status: 'error' });
    }
  }

  function closePlanChange(open: boolean) {
    if (open || applying) return;
    setPendingPlanKey(null);
    setPreview(null);
  }

  async function confirmPlanChange() {
    if (!pendingPlanKey || preview?.status !== 'ready' || preview.preview.blockedBySchedule) return;

    // Never charge a plan the preview did not describe: a stale dialog must
    // refresh instead of confirming a different target.
    if (preview.preview.targetPlanKey !== pendingPlanKey) {
      await openPlanChange(pendingPlanKey);
      return;
    }

    setApplying(true);
    try {
      const request = billingCardRequest(
        { type: 'change', planKey: preview.preview.targetPlanKey },
        personal,
      );
      const result = await apiPost<ChangePlanResult>(request.url, request.body);

      // A paid upgrade: the customer completes the prorated difference in
      // hosted Checkout, and the return page reconciles the result.
      if (result.status === 'payment_required') {
        if (result.checkoutUrl) {
          window.location.assign(result.checkoutUrl);
        } else {
          toast.error(t('change_plan_failed'));
        }
        return;
      }

      const feedback = planChangeFeedback(result);
      toast.success(t(feedback.messageKey));

      setPendingPlanKey(null);
      setPreview(null);
      onChanged();
      if (result.status === 'applied') {
        // The entitlement moves on `customer.subscription.updated`, which may
        // arrive just after the Stripe call; refresh once more so the plan card
        // does not keep contradicting the subscription card.
        scheduleRefresh();
      }
    } catch {
      toast.error(t('change_plan_failed'));
    } finally {
      setApplying(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('plan_change_title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {currentPlanName && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{t('current_plan_label')}</span>
            <span className="font-medium">{currentPlanName}</span>
          </div>
        )}

        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">{t('status_label')}</span>
          <span className="font-medium">{statusLabel}</span>
        </div>

        {cancellationDate ? (
          <p className="text-sm font-medium text-destructive">
            {t('scheduled_cancellation', { date: formatDate(cancellationDate, locale) })}
          </p>
        ) : (
          // A pending change states the same date below, so the renewal row
          // would repeat it.
          !view.pendingPlanKey &&
          period && (
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{t(period.labelKey)}</span>
              <span className="font-medium">
                {t(period.messageKey, { date: formatDate(period.date, locale) })}
              </span>
            </div>
          )
        )}

        {view.pendingPlanKey && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {view.currentPeriodEnd
                ? t('pending_change_dated', {
                    current: currentPlanName ?? '',
                    plan: planName(view.pendingPlanKey),
                    date: formatDate(view.currentPeriodEnd, locale),
                  })
                : t('pending_change', { plan: planName(view.pendingPlanKey) })}
            </p>
            {view.canChangePlan && (
              <Button
                variant="outline"
                size="sm"
                onClick={keepCurrentPlan}
                disabled={busy !== null}
              >
                {busy === 'keep' ? (
                  <Loader2 className="size-3.5 mr-2 animate-spin" />
                ) : (
                  <Undo2 className="size-3.5 mr-2" />
                )}
                {t('keep_current_plan')}
              </Button>
            )}
          </div>
        )}

        {invoiceHref(view.hostedInvoiceUrl) && (
          <a
            href={invoiceHref(view.hostedInvoiceUrl) ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
          >
            {t('invoice_link')}
            <ExternalLink className="size-3" />
          </a>
        )}

        {(!actions || view.provider === 'mock') && (
          <p className="text-sm text-muted-foreground">{t(noActionsMessageKey(view))}</p>
        )}

        {actions && <Separator />}

        <div className="flex flex-wrap gap-2">
          {view.canManagePortal && (
            <Button variant="outline" onClick={openPortal} disabled={busy !== null}>
              {busy === 'portal' ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : (
                <CreditCard className="size-4 mr-2" />
              )}
              {t('manage_payments')}
            </Button>
          )}

          {view.canCancel && (
            <Button
              variant="outline"
              onClick={toggleCancellation}
              disabled={busy !== null}
              aria-label={
                view.cancelAtPeriodEnd ? t('resume_subscription') : t('cancel_subscription')
              }
            >
              {busy === 'cancel' ? (
                <Loader2 className="size-4 mr-2 animate-spin" />
              ) : view.cancelAtPeriodEnd ? (
                <RefreshCw className="size-4 mr-2" />
              ) : (
                <XCircle className="size-4 mr-2" />
              )}
              {view.cancelAtPeriodEnd ? t('resume_subscription') : t('cancel_subscription')}
            </Button>
          )}
        </div>

        {view.canChangePlan && alternatives.length > 0 && (
          <>
            <Separator />
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('change_plan')}</p>
              <div className="flex flex-wrap gap-2">
                {alternatives.map((plan) => (
                  <Button
                    key={plan.key}
                    variant="secondary"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => openPlanChange(plan.key)}
                  >
                    {plan.name} · {fmt(plan.priceMonthly, plan.currency)}
                  </Button>
                ))}
              </div>
            </div>
          </>
        )}
      </CardContent>

      <PlanChangeDialog
        open={pendingPlanKey !== null}
        state={preview}
        title={t('plan_change_confirm_title')}
        description={t('plan_change_confirm_description')}
        rows={[
          { label: t('plan_change_current'), value: currentPlanName ?? '' },
          { label: t('plan_change_target'), value: targetPlanName },
        ]}
        replacedPlanName={replacedPlanName}
        keptPlanName={currentPlanName ?? ''}
        applying={applying}
        onOpenChange={closePlanChange}
        onConfirm={confirmPlanChange}
        onRetry={() => {
          if (pendingPlanKey) void openPlanChange(pendingPlanKey);
        }}
        onKeepCurrentPlan={keepCurrentPlan}
      />
    </Card>
  );
}
