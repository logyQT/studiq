import type { UsageRow } from '@studiq/server/models/usage.model';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { UsageCard } from '@/components/billing/usage-card';
import pl from '@/i18n/messages/pl.json';

/** The usage card of the plan pages (#1331). */

const state = vi.hoisted((): { rows: UsageRow[] | undefined; isError: boolean } => ({
  rows: undefined,
  isError: false,
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: state.rows, isError: state.isError, refetch: () => {} }),
}));
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'user-1' } }),
}));
vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({ activeOrg: null, isPending: false }),
}));

function row(overrides: Partial<UsageRow>): UsageRow {
  return {
    key: 'max_decks',
    scope: 'user',
    used: 1,
    limit: 10,
    source: 'personal',
    resetsAt: null,
    ...overrides,
  };
}

function render(
  rows: UsageRow[] | undefined,
  { isError = false, raisesOrgLimits = false } = {},
): string {
  state.rows = rows;
  state.isError = isError;
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'pl', messages: pl, timeZone: 'UTC' },
      createElement(UsageCard, { upgradePath: '/app/upgrade', raisesOrgLimits }),
    ),
  );
}

describe('UsageCard', () => {
  it('shows the count, the limit and the layer it comes from', () => {
    const markup = render([row({ used: 3, limit: 5, source: 'seat' })]);

    expect(markup).toContain('3 / 5 talii');
    expect(markup).toContain('z Twojej licencji');
    expect(markup).toContain('role="progressbar"');
  });

  it('shows an unlimited row without a bar', () => {
    const markup = render([row({ used: 2, limit: -1 })]);

    expect(markup).toContain('2 talie · Bez limitu');
    expect(markup).not.toContain('role="progressbar"');
  });

  it.each([
    [8, 'Prawie pełne', 'text-warning'],
    [10, 'Limit osiągnięty', 'text-destructive'],
  ])('marks %i of 10 and offers the upgrade', (used, label, tone) => {
    const markup = render([row({ used })]);

    expect(markup).toContain(label);
    expect(markup).toContain(tone);
    expect(markup).toContain('href="/app/upgrade"');
  });

  it('offers no upgrade below the threshold', () => {
    expect(render([row({ used: 7 })])).not.toContain('href=');
  });

  it('offers the upgrade for a limit of the caller, whichever plan gives it now', () => {
    expect(render([row({ used: 10, source: 'org' })])).toContain('href=');
  });

  it('offers a limit of the organisation only on the page that can raise it', () => {
    const students = [row({ key: 'max_students', scope: 'org', used: 10, source: 'org' })];

    expect(render(students)).not.toContain('href=');
    expect(render(students, { raisesOrgLimits: true })).toContain('href=');
  });

  it('is absent without a limit, and says so when the read fails', () => {
    expect(render([])).toBe('');
    expect(render(undefined, { isError: true })).toContain('Nie udało się wczytać wykorzystania.');
  });
});
