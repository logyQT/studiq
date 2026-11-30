'use client';

import type { ChangePlanPreview } from '@studiq/server/lib/payment/payment-gateway';
import { Button, Dialog, DialogContent, DialogFooter } from '@studiq/ui';
import { Loader2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { DialogHeading } from '@/components/shared/dialog-heading';
import { formatDate } from '@/lib/datetime';

export type PlanChangePreviewState =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; preview: ChangePlanPreview };

/** One labelled fact of the change the dialog confirms. */
export interface PlanChangeRow {
  label: string;
  value: string;
}

interface PlanChangeDialogProps {
  open: boolean;
  state: PlanChangePreviewState | null;
  /** The change being confirmed; each surface names its own. */
  title: string;
  description: string;
  /**
   * The rows that describe the change, resolved by the caller: the billing page
   * names two plans, the seats page two seat counts.
   */
  rows: readonly PlanChangeRow[];
  /** The plan of a pending scheduled change this dialog may replace. */
  replacedPlanName: string;
  /**
   * The plan a dated plan downgrade keeps until the period end. Supplied by the
   * billing page, which already resolved the current plan's name.
   */
  keptPlanName?: string;
  /**
   * Which surface is confirming. A plan change and a seat change both show an
   * amount and a date; only the seat change states the M365 rule — nothing is
   * refunded or credited, and the higher count stays to the period end.
   * Stated by the caller, never inferred from the direction.
   */
  settlement?: 'plan' | 'seats';
  /** The action label; each surface names what confirm does. */
  confirmLabel?: string;
  applying: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onRetry: () => void;
  onKeepCurrentPlan: () => void;
}

function formatMoney(amount: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount / 100);
}

/**
 * Confirmation for a plan or seat-count change. The amount and effective date
 * come from the server preview; the confirmed change is a separate call made
 * only from `onConfirm`, so opening or cancelling this dialog changes nothing.
 *
 * A negative `amountDue` on a seat decrease is a credit the provider applies to
 * the next invoice, so it renders as a labelled credit, never as a negative
 * charge.
 */
export function PlanChangeDialog({
  open,
  state,
  title,
  description,
  rows,
  replacedPlanName,
  keptPlanName,
  settlement = 'plan',
  confirmLabel,
  applying,
  onOpenChange,
  onConfirm,
  onRetry,
  onKeepCurrentPlan,
}: PlanChangeDialogProps) {
  const t = useTranslations('BillingPage');
  const locale = useLocale();
  const preview = state?.status === 'ready' ? state.preview : null;
  const blocked = preview?.blockedBySchedule === true;
  const amountDue = preview?.amountDue ?? 0;
  // A seat decrease keeps the higher count to the period end: nothing is
  // refunded and nothing is credited, so it reads as a dated rule, not money.
  // A provider with no renewal boundary (the mock) reports the change as
  // effective now, and the copy says it applies immediately.
  const seatDecrease = settlement === 'seats' && preview?.direction === 'downgrade';
  const immediateSeatDecrease =
    settlement === 'seats' &&
    preview?.direction === 'downgrade' &&
    new Date(preview.effectiveAt).getTime() <= Date.now();
  // A plan downgrade keeps the current plan to the renewal; the simulation has
  // no renewal boundary and applies it at once. An increase pays the prorated
  // difference today, so it needs no dated rule.
  const planDowngrade = settlement === 'plan' && preview?.direction === 'downgrade';
  const planUpgrade = settlement === 'plan' && preview?.direction === 'upgrade';
  // The simulation is stated by the provider, never inferred from the date: a
  // real downgrade on a past-due subscription also has a date already passed.
  const simulated = preview?.simulated === true;
  const datedPlanDowngrade = planDowngrade && !simulated;
  // A date row that states "today" adds nothing: an upgrade always starts
  // today, and the simulation applies at once.
  const effectiveAtIsNow =
    preview !== null && new Date(preview.effectiveAt).getTime() <= Date.now();
  const showEffectiveRow = !planDowngrade && !planUpgrade && !effectiveAtIsNow;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeading title={title} description={description} />

        {state?.status === 'loading' && (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('plan_change_preview_loading')}
          </div>
        )}

        {state?.status === 'error' && (
          <p className="py-2 text-sm text-destructive">{t('plan_change_preview_failed')}</p>
        )}

        {blocked && (
          <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
            {t('plan_change_blocked_by_schedule', { plan: replacedPlanName })}
          </p>
        )}

        {state?.status === 'ready' && !blocked && (
          <div className="space-y-3 text-sm">
            {rows.map((row) => (
              <div key={row.label} className="flex items-center justify-between">
                <span className="text-muted-foreground">{row.label}</span>
                <span className="font-medium">{row.value}</span>
              </div>
            ))}
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('plan_change_amount')}</span>
              <span className="font-medium">
                {amountDue > 0
                  ? formatMoney(amountDue, state.preview.currency, locale)
                  : t('plan_change_no_charge')}
              </span>
            </div>
            {showEffectiveRow && (
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('plan_change_effective')}</span>
                <span className="font-medium">{formatDate(state.preview.effectiveAt, locale)}</span>
              </div>
            )}
            {datedPlanDowngrade && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {t('plan_change_keep_until', {
                  plan: keptPlanName ?? '',
                  date: formatDate(state.preview.effectiveAt, locale),
                })}
              </p>
            )}
            {planDowngrade && simulated && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {t('plan_change_mock_applies_now')}
              </p>
            )}
            {planUpgrade && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {t('plan_change_upgrade_credited')}
              </p>
            )}
            {settlement === 'seats' && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {seatDecrease
                  ? immediateSeatDecrease
                    ? t('plan_change_seats_applied_now')
                    : t('plan_change_seats_stay_until', {
                        date: formatDate(state.preview.effectiveAt, locale),
                      })
                  : t('plan_change_seats_pay_today')}
              </p>
            )}
            {state.preview.replacesPendingPlanKey && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {t('plan_change_replaces_schedule', { plan: replacedPlanName })}
              </p>
            )}
            {state.preview.resumesAtPeriodEnd && (
              <p className="rounded-md bg-muted px-3 py-2 text-muted-foreground">
                {t('plan_change_resume_notice')}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={applying}>
            {t('plan_change_cancel')}
          </Button>
          {blocked ? (
            <Button variant="secondary" onClick={onKeepCurrentPlan} disabled={applying}>
              {t('keep_current_plan')}
            </Button>
          ) : state?.status === 'error' ? (
            <Button variant="secondary" onClick={onRetry}>
              {t('retry')}
            </Button>
          ) : state?.status === 'ready' ? (
            <Button onClick={onConfirm} disabled={applying}>
              {applying && <Loader2 className="size-4 mr-2 animate-spin" />}
              {confirmLabel ??
                (planUpgrade ? t('plan_change_confirm_pay') : t('plan_change_confirm'))}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
