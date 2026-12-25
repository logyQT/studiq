import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReportsToolbar } from '@/components/question-reports/reports-toolbar';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

function ToolbarHarness({ sort }: { sort: string }) {
  const t = useTranslations('QuestionReports');
  return createElement(ReportsToolbar, {
    searchInput: '',
    onSearchChange: () => {},
    status: 'open',
    onStatusChange: () => {},
    sort,
    onSortChange: () => {},
    t,
  });
}

function render(sort: string, locale: 'pl' | 'en', messages: typeof pl | typeof en): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages, timeZone: 'UTC' },
      createElement(ToolbarHarness, { sort }),
    ),
  );
}

describe('ReportsToolbar', () => {
  it('grows the search field and stays visible on small screens', () => {
    const markup = render('updated_at:desc', 'pl', pl);

    expect(markup).toContain('lg:basis-0');
    expect(markup).not.toContain('lg:max-w-md');
    expect(markup).not.toContain('max-sm:hidden');
  });

  it('orders search, status and sort and renders the sort trigger through SortSelect', () => {
    const markup = render('updated_at:desc', 'pl', pl);
    const searchIndex = markup.indexOf('aria-label="Szukaj po treści pytania lub nazwie grupy"');
    const statusIndex = markup.indexOf('aria-label="Status"');
    const sortIndex = markup.indexOf('aria-label="Sortowanie"');

    expect(searchIndex).toBeGreaterThan(-1);
    expect(statusIndex).toBeGreaterThan(searchIndex);
    expect(sortIndex).toBeGreaterThan(statusIndex);
    expect(markup).toContain('w-48 truncate');
  });

  it('labels the sort control in both locales', () => {
    expect(render('created_at:desc', 'pl', pl)).toContain('aria-label="Sortowanie"');
    expect(render('created_at:desc', 'en', en)).toContain('aria-label="Sort"');
  });

  it('keeps the three sort options and their labels through SortSelect', () => {
    const source = readFileSync(
      join(process.cwd(), 'apps/web/src/components/question-reports/reports-toolbar.tsx'),
      'utf8',
    );

    expect(source).toContain('<SortSelect');
    expect(source).toContain('triggerClassName="w-48 truncate"');
    expect(source).toContain("ariaLabel={t('sort_label')}");
    expect(source).toMatch(
      /\{\s*value:\s*'updated_at:desc',\s*label:\s*t\('sort_last_activity'\)\s*\}/,
    );
    expect(source).toMatch(/\{\s*value:\s*'created_at:desc',\s*label:\s*t\('sort_newest'\)\s*\}/);
    expect(source).toMatch(/\{\s*value:\s*'created_at:asc',\s*label:\s*t\('sort_oldest'\)\s*\}/);
  });
});
