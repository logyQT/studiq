import type { ChangePlanPreview } from '@studiq/server/lib/payment/payment-gateway';
import type * as Ui from '@studiq/ui';
import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  PlanChangeDialog,
  type PlanChangePreviewState,
} from '@/components/billing/plan-change-dialog';
import en from '@/i18n/messages/en.json';

// Dialog content renders through a portal, which a static render skips. The
// dialog parts become plain wrappers so the body is part of the markup.
vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const wrapper = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: wrapper,
    DialogContent: wrapper,
    DialogDescription: wrapper,
    DialogFooter: wrapper,
    DialogHeader: wrapper,
    DialogTitle: wrapper,
  };
});

const preview: ChangePlanPreview = {
  direction: 'upgrade',
  currentPlanKey: 'ace',
  targetPlanKey: 'pro',
  amountDue: 3999,
  currency: 'PLN',
  effectiveAt: '2027-01-15T12:00:00.000Z',
  resumesAtPeriodEnd: false,
  replacesPendingPlanKey: null,
  blockedBySchedule: false,
};

function render(
  state: PlanChangePreviewState,
  options: {
    settlement?: 'plan' | 'seats';
    replacedPlanName?: string;
    keptPlanName?: string;
  } = {},
) {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(PlanChangeDialog, {
        open: true,
        state,
        title: en.BillingPage.plan_change_confirm_title,
        description: en.BillingPage.plan_change_confirm_description,
        rows: [
          { label: en.BillingPage.plan_change_current, value: 'StudiQ Ace' },
          { label: en.BillingPage.plan_change_target, value: 'StudiQ Max' },
        ],
        replacedPlanName: options.replacedPlanName ?? 'StudiQ Plus',
        keptPlanName: options.keptPlanName ?? 'StudiQ Ace',
        settlement: options.settlement,
        applying: false,
        onOpenChange: () => {},
        onConfirm: () => {},
        onRetry: () => {},
        onKeepCurrentPlan: () => {},
      }),
    ),
  );
}

describe('PlanChangeDialog', () => {
  it('shows the current plan, the target plan and the amount due today', () => {
    const markup = render({ status: 'ready', preview });

    expect(markup).toContain('StudiQ Ace');
    expect(markup).toContain('StudiQ Max');
    expect(markup).toContain(en.BillingPage.plan_change_amount);
    expect(markup).toContain('39.99');
    // An upgrade always starts today, so the date row adds nothing.
    expect(markup).not.toContain(en.BillingPage.plan_change_effective);
    expect(markup).not.toContain('01/15/2027');
  });

  it('presents a seat decrease as no charge, with the seats kept until the renewal', () => {
    const markup = render(
      { status: 'ready', preview: { ...preview, direction: 'downgrade', amountDue: 0 } },
      { settlement: 'seats' },
    );

    expect(markup).toContain(en.BillingPage.plan_change_amount);
    expect(markup).toContain(en.BillingPage.plan_change_no_charge);
    expect(markup).toContain(
      en.BillingPage.plan_change_seats_stay_until.replace('{date}', '01/15/2027'),
    );
    // No refund and no credit: the old credit row must not come back.
    expect(markup).not.toContain(en.BillingPage.plan_change_seats_pay_today);
  });

  it('presents a seat decrease the provider applies now as no charge, applied now', () => {
    const markup = render(
      {
        status: 'ready',
        preview: {
          ...preview,
          direction: 'downgrade',
          amountDue: 0,
          effectiveAt: new Date(Date.now() - 1_000).toISOString(),
        },
      },
      { settlement: 'seats' },
    );

    expect(markup).toContain(en.BillingPage.plan_change_no_charge);
    expect(markup).toContain(en.BillingPage.plan_change_seats_applied_now);
    // A boundary that already passed must not render "until <past date>".
    expect(markup).not.toContain(en.BillingPage.plan_change_seats_stay_until.split('{date}').at(0));
  });

  it('keeps the plan downgrade an amount row, with no charge at zero', () => {
    const markup = render({
      status: 'ready',
      preview: { ...preview, direction: 'downgrade', amountDue: 0 },
    });

    expect(markup).toContain(en.BillingPage.plan_change_amount);
    expect(markup).toContain(en.BillingPage.plan_change_no_charge);
    expect(markup).not.toContain(en.BillingPage.plan_change_seats_stay_until.split('{date}').at(0));
  });

  it('states the plan kept until the renewal for a dated downgrade', () => {
    const markup = render(
      {
        status: 'ready',
        preview: { ...preview, direction: 'downgrade', amountDue: 0 },
      },
      { keptPlanName: 'StudiQ Ace' },
    );

    expect(markup).toContain(
      en.BillingPage.plan_change_keep_until
        .replace('{plan}', 'StudiQ Ace')
        .replace('{date}', '01/15/2027'),
    );
    // The date is stated once: no separate "effective from" row.
    expect(markup).not.toContain(en.BillingPage.plan_change_effective);
  });

  it('says a simulated downgrade applies now instead of naming a renewal', () => {
    const markup = render({
      status: 'ready',
      preview: {
        ...preview,
        direction: 'downgrade',
        amountDue: 0,
        effectiveAt: new Date(Date.now() - 1_000).toISOString(),
        simulated: true,
      },
    });

    expect(markup).toContain(en.BillingPage.plan_change_mock_applies_now);
    expect(markup).not.toContain(en.BillingPage.plan_change_keep_until.split('{plan}').at(0));
    expect(markup).not.toContain(en.BillingPage.plan_change_effective);
  });

  it('never labels a real downgrade a simulation, even when its date has passed', () => {
    // A past-due subscription has a `current_period_end` in the past; the date
    // alone must not claim the provider is simulated.
    const markup = render({
      status: 'ready',
      preview: {
        ...preview,
        direction: 'downgrade',
        amountDue: 0,
        effectiveAt: new Date(Date.now() - 86_400_000).toISOString(),
      },
    });

    expect(markup).not.toContain(en.BillingPage.plan_change_mock_applies_now);
    expect(markup).toContain(en.BillingPage.plan_change_keep_until.split('{plan}').at(0));
  });

  it('says an upgrade credits the rest of the period and offers to pay', () => {
    const markup = render({ status: 'ready', preview });

    expect(markup).toContain(en.BillingPage.plan_change_upgrade_credited);
    expect(markup).toContain(en.BillingPage.plan_change_confirm_pay);
    expect(markup).not.toContain(en.BillingPage.plan_change_keep_until.split('{plan}').at(0));
  });

  it('keeps the seat confirm labels for a seat upgrade', () => {
    const markup = render(
      { status: 'ready', preview: { ...preview, direction: 'upgrade', amountDue: 3999 } },
      { settlement: 'seats' },
    );

    expect(markup).toContain(en.BillingPage.plan_change_confirm);
    expect(markup).not.toContain(en.BillingPage.plan_change_confirm_pay);
    expect(markup).not.toContain(en.BillingPage.plan_change_upgrade_credited);
  });

  it('says a seat increase is paid today', () => {
    const markup = render(
      { status: 'ready', preview: { ...preview, direction: 'upgrade', amountDue: 3999 } },
      { settlement: 'seats' },
    );

    expect(markup).toContain(en.BillingPage.plan_change_amount);
    expect(markup).toContain('39.99');
    expect(markup).toContain(en.BillingPage.plan_change_seats_pay_today);
  });

  it('says a change resumes a scheduled cancellation', () => {
    const markup = render({
      status: 'ready',
      preview: { ...preview, resumesAtPeriodEnd: true },
    });

    expect(markup).toContain(en.BillingPage.plan_change_resume_notice);
  });

  it('says a change replaces a scheduled change', () => {
    const markup = render(
      { status: 'ready', preview: { ...preview, replacesPendingPlanKey: 'spark' } },
      { replacedPlanName: 'StudiQ Plus' },
    );

    expect(markup).toContain('This change replaces your scheduled change to StudiQ Plus.');
  });

  it('offers to keep the current plan, not Confirm, when a schedule blocks the preview', () => {
    const markup = render({
      status: 'ready',
      preview: { ...preview, blockedBySchedule: true, replacesPendingPlanKey: 'spark' },
    });

    expect(markup).toContain(
      'You already have a scheduled change to StudiQ Plus. Keep your current plan before choosing another.',
    );
    expect(markup).toContain(en.BillingPage.keep_current_plan);
    expect(markup).not.toContain(en.BillingPage.plan_change_confirm);
    expect(markup).not.toContain(en.BillingPage.retry);
  });

  it('omits the resume notice when the subscription does not cancel', () => {
    expect(render({ status: 'ready', preview })).not.toContain(
      en.BillingPage.plan_change_resume_notice,
    );
  });

  it('shows a preview error with a retry instead of a confirm action', () => {
    const markup = render({ status: 'error' });

    expect(markup).toContain(en.BillingPage.plan_change_preview_failed);
    expect(markup).toContain(en.BillingPage.retry);
    expect(markup).not.toContain(en.BillingPage.plan_change_confirm);
  });

  it('holds the confirm action while the amount is loading', () => {
    const markup = render({ status: 'loading' });

    expect(markup).toContain(en.BillingPage.plan_change_preview_loading);
    expect(markup).not.toContain(en.BillingPage.plan_change_confirm);
  });
});
