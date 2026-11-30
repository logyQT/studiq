import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ScheduledSeatReductions } from '@/components/manage/scheduled-seat-reductions';
import { SeatPoolsTable, type SeatPool } from '@/components/manage/seat-pools-table';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

/**
 * The scheduled-reduction notice is Stripe-only: the mock driver applies a
 * decrease immediately, so `MGR-SEAT-04` cannot render the pending state. This
 * render test pins the copy and the table hint instead (operator QA: the notice
 * named no licence tier, no current paid count, and read "spadnie do 10 dnia").
 */
const pool: SeatPool = {
  id: 'ai_pro',
  planLabel: 'StudiQ AI Pro',
  total: 11,
  assigned: 4,
  pendingQuantity: 10,
  pendingQuantityAt: '2026-12-29T12:00:00.000Z',
};

function reduction(value: SeatPool) {
  return {
    id: value.id,
    planLabel: value.planLabel,
    paid: value.total,
    target: value.pendingQuantity ?? 0,
    at: value.pendingQuantityAt ?? '',
  };
}

function render(locale: 'en' | 'pl', element: ReactElement): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      {
        locale,
        messages: locale === 'pl' ? pl : en,
        timeZone: 'UTC',
      },
      element,
    ),
  );
}

describe('scheduled seat reduction', () => {
  it('names the licence, the current paid count, the target and the date', () => {
    const markup = render(
      'pl',
      createElement(ScheduledSeatReductions, { reductions: [reduction(pool)] }),
    );

    expect(markup).toContain('StudiQ AI Pro');
    expect(markup).toContain('z 11 do 10');
    expect(markup).toContain('29.12.2026');
    expect(markup).toContain(pl.ManageSeatsPage.reductions_scheduled_label);
  });

  it('states the same reduction in English', () => {
    const markup = render(
      'en',
      createElement(ScheduledSeatReductions, { reductions: [reduction(pool)] }),
    );

    expect(markup).toContain('StudiQ AI Pro');
    expect(markup).toContain('from 11 to 10');
    expect(markup).toContain('12/29/2026');
  });

  it('names each pool separately when two reductions are scheduled', () => {
    const markup = render(
      'pl',
      createElement(ScheduledSeatReductions, {
        reductions: [
          reduction(pool),
          reduction({
            ...pool,
            id: 'max',
            planLabel: 'StudiQ Max',
            total: 20,
            pendingQuantity: 15,
          }),
        ],
      }),
    );

    expect(markup).toContain('StudiQ AI Pro');
    expect(markup).toContain('StudiQ Max');
    expect(markup).toContain('z 11 do 10');
    expect(markup).toContain('z 20 do 15');
  });

  it('shows the scheduled target under the purchased count, named for a tooltip', () => {
    const markup = render('pl', createElement(SeatPoolsTable, { pools: [pool] }));

    expect(markup).toContain('11');
    expect(markup).toContain('→ 10 · 29.12.2026');
    expect(markup).toContain('Zaplanowane zmniejszenie: 10 miejsc od 29.12.2026.');
  });

  it('leaves a pool without a scheduled reduction unchanged', () => {
    const markup = render(
      'pl',
      createElement(SeatPoolsTable, {
        pools: [{ id: 'plus', planLabel: 'Plus', total: 40, assigned: 12 }],
      }),
    );

    expect(markup).toContain('Plus');
    expect(markup).not.toContain('→');
  });
});
