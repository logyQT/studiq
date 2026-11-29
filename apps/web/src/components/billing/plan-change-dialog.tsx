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
   * How the provider settles the change. A plan downgrade is scheduled at
   * period end and prorates nothing, so its row is an amount like any other. A
   * seat decrease is settled as a credit on the next invoice, so it reads as a
   * credit. Stated by the caller, never inferred from the direction.
   */
  settlement?: 'plan' | 'seats';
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
  settlement = 'plan',
  applying,
  onOpenChange,
  onConfirm,
  onRetry,
  onKeepCurrentPlan,
}: PlanChangeDialogProps) {
  const t = useTranslations('BillingPage');
  const locale = useLocale();
  const blocked = state?.status === 'ready' && state.preview.blockedBySchedule;
  const amountDue = state?.status === 'ready' ? state.preview.amountDue : 0;
  // Only a seat decrease is credited on the next invoice, so only it reads as a
  // credit. A negative figure is never printed as a charge.
  const credit =
    settlement === 'seats' && state?.status === 'ready' && state.preview.direction === 'downgrade';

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
              <span className="text-muted-foreground">
                {credit ? t('plan_change_credit_label') : t('plan_change_amount')}
              </span>
              <span className="font-medium">
                {amountDue === 0 || (!credit && amountDue < 0)
                  ? t('plan_change_no_charge')
                  : formatMoney(Math.abs(amountDue), state.preview.currency, locale)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('plan_change_effective')}</span>
              <span className="font-medium">{formatDate(state.preview.effectiveAt, locale)}</span>
            </div>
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
              {t('plan_change_confirm')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
