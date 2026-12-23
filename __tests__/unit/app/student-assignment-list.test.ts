import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  StudentAssignmentList,
  type StudentAssignment,
} from '@/components/assignments/student-assignment-list';
import pl from '@/i18n/messages/pl.json';

vi.mock('next/link', async () => {
  const { createElement: h } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      h('a', { href, ...rest }, children),
  };
});

const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

function assignment(overrides: Partial<StudentAssignment> & { id: string }): StudentAssignment {
  return {
    title: overrides.id,
    description: null,
    deadline: null,
    start_time: null,
    time_limit_min: null,
    question_count: 1,
    total_points: 1,
    show_results: true,
    max_attempts: 1,
    attempts_used: 0,
    attempt: null,
    last_completed_attempt: null,
    ...overrides,
  };
}

/** Two pending rows (nearest deadline held by „Zadanie Z”) and one completed row. */
const pendingNoon = assignment({
  id: 'zadanie-z',
  title: 'Zadanie Z',
  description: 'Równania liniowe',
  deadline: inDays(2),
});
const pendingLater = assignment({ id: 'zadanie-a', title: 'Zadanie A', deadline: inDays(5) });
const completed = assignment({
  id: 'zadanie-c',
  title: 'Zadanie C',
  max_attempts: 1,
  attempts_used: 1,
  last_completed_attempt: {
    id: 'attempt-1',
    score: 1,
    total_questions: 1,
    total_points: 1,
    completed_at: inDays(-1),
    expired_at: null,
    started_at: inDays(-1),
  },
});

function render(
  search: string,
  sort: string,
  assignments: StudentAssignment[] = [pendingNoon, pendingLater, completed],
): string {
  const node: ReactElement = createElement(StudentAssignmentList, {
    assignments,
    search,
    sort,
    onSearchChange: () => {},
    onSortChange: () => {},
  });

  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'pl', messages: pl, timeZone: 'UTC' }, node),
  );
}

/** The markup of the section whose `<h2>` carries the heading, up to its close. */
function section(html: string, heading: string): string {
  const start = html.indexOf(`>${heading}<`);
  expect(start, `section "${heading}"`).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</section>', start));
}

/** The assignment links a fragment renders, in document order. */
function links(fragment: string): string[] {
  return [...fragment.matchAll(/href="(\/app\/assignments\/[^"]+)"/g)].map(
    (match) => match[1] ?? '',
  );
}

describe('StudentAssignmentList', () => {
  it('renders one row link per assignment under its counted status heading', () => {
    const html = render('', 'deadline:asc');

    expect(links(section(html, 'Oczekujące (2)'))).toEqual([
      '/app/assignments/zadanie-z',
      '/app/assignments/zadanie-a',
    ]);
    expect(links(section(html, 'Ukończone (1)'))).toEqual(['/app/assignments/zadanie-c']);
    expect(html).not.toContain('<h1');
  });

  it('restores the nearest deadline first when the server order is reversed', () => {
    const html = render('', 'deadline:asc', [pendingLater, pendingNoon, completed]);

    expect(links(section(html, 'Oczekujące (2)'))).toEqual([
      '/app/assignments/zadanie-z',
      '/app/assignments/zadanie-a',
    ]);
  });

  it('reverses a section when the furthest deadline comes first', () => {
    const html = render('', 'deadline:desc');

    expect(links(section(html, 'Oczekujące (2)'))).toEqual([
      '/app/assignments/zadanie-a',
      '/app/assignments/zadanie-z',
    ]);
  });

  it('orders a section by title A-Z on request', () => {
    const html = render('', 'title:asc');

    expect(links(section(html, 'Oczekujące (2)'))).toEqual([
      '/app/assignments/zadanie-a',
      '/app/assignments/zadanie-z',
    ]);
  });

  it('hides non-matching rows and every section the search emptied', () => {
    const html = render('zadanie z', 'deadline:asc');

    expect(html).toContain('Oczekujące (1)');
    expect(links(html)).toEqual(['/app/assignments/zadanie-z']);
    expect(html).not.toContain('Zadanie A');
    expect(html).not.toContain('Ukończone');
  });

  it('matches the description as well as the title', () => {
    const html = render('liniowe', 'deadline:asc');

    expect(links(html)).toEqual(['/app/assignments/zadanie-z']);
  });

  it('shows the no-results state, never the collection empty state, when a search matches nothing', () => {
    const html = render('fizyka', 'deadline:asc');

    expect(html).toContain('Nie znaleziono kartkówek dla „fizyka”');
    expect(html).toContain('Wyczyść filtry');
    expect(html).not.toContain('Brak kartkówek');
    expect(html).not.toContain('Oczekujące');
  });

  it('names the search field and shows the text it holds', () => {
    const html = render('algebra', 'deadline:asc');

    expect(html).toContain('placeholder="Szukaj kartkówek..."');
    expect(html).toContain('value="algebra"');
  });

  it('names the sort control for assistive technology', () => {
    const html = render('', 'deadline:asc');

    const trigger = /<button[^>]*role="combobox"[^>]*>/.exec(html)?.[0] ?? '';

    expect(trigger).toContain('aria-label="Sortowanie"');
  });
});

describe('the assignments page keeps the house layout', () => {
  const source = readFileSync(
    join(process.cwd(), 'apps/web/src/app/(frontend)/app/assignments/page.tsx'),
    'utf8',
  );

  it('sets no centred column, no page maximum and no page padding', () => {
    expect(source).not.toMatch(/\bmax-w-/);
    expect(source).not.toMatch(/\bmx-auto\b/);
    expect(source).not.toMatch(/\bp-6\b/);
  });

  it('renders the shared assignment page header with the page title', () => {
    expect(source).toContain('<AssignmentListHeader');
    expect(source).toContain("t('title')");
    expect(source).not.toMatch(/<h1\b/);
  });
});
