import { NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  TeacherAssignmentList,
  type TeacherAssignment,
} from '@/components/assignments/teacher-assignment-list';
import pl from '@/i18n/messages/pl.json';
import {
  TEACHER_ASSIGNMENT_SORT,
  DEFAULT_TEACHER_ASSIGNMENT_SORT,
} from '@/lib/student-assignment-list';

vi.mock('next/link', async () => {
  const { createElement: h } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      h('a', { href, ...rest }, children),
  };
});

const alpha = {
  id: 'id-alpha',
  title: 'Alfa',
  description: 'Równania liniowe',
  status: 'draft' as const,
  deadline: '2026-12-20T10:00:00Z',
  question_count: 3,
  total_points: 10,
  created_at: '2026-12-03T10:00:00Z',
  updated_at: '2026-12-03T10:00:00Z',
};

const beta = {
  id: 'id-beta',
  title: 'Beta',
  description: 'Kąty i trójkąty',
  status: 'published' as const,
  deadline: null,
  question_count: 1,
  total_points: 2,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-10T10:00:00Z',
};

const gamma = {
  id: 'id-gamma',
  title: 'Gamma',
  description: null,
  status: 'published' as const,
  deadline: null,
  question_count: 2,
  total_points: 5,
  created_at: '2026-12-02T10:00:00Z',
  updated_at: '2026-12-04T10:00:00Z',
};

const rows: TeacherAssignment[] = [alpha, beta, gamma];

function render(search: string, sort: string, assignments: TeacherAssignment[] = rows): string {
  const node: ReactElement = createElement(TeacherAssignmentList, {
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

function links(html: string): string[] {
  return [...html.matchAll(/href="(\/edu\/assignments\/[^"]+)"/g)].map((match) => match[1] ?? '');
}

describe('TeacherAssignmentList', () => {
  it('renders every teacher row with its link, status badge and metadata', () => {
    const html = render('', DEFAULT_TEACHER_ASSIGNMENT_SORT);

    expect(links(html)).toEqual([
      '/edu/assignments/id-alpha',
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-beta',
    ]);
    expect(html).toContain('Opublikowane');
    expect(html).toContain('Szkic');
    expect(html).toContain('3 pytania');
    expect(html).toContain('10 pkt');
  });

  it('filters the teacher list by title or description and keeps draft rows', () => {
    expect(links(render('alfa', DEFAULT_TEACHER_ASSIGNMENT_SORT))).toEqual([
      '/edu/assignments/id-alpha',
    ]);
    expect(links(render('równania', DEFAULT_TEACHER_ASSIGNMENT_SORT))).toEqual([
      '/edu/assignments/id-alpha',
    ]);
    expect(links(render('TRÓJKĄTY', DEFAULT_TEACHER_ASSIGNMENT_SORT))).toEqual([
      '/edu/assignments/id-beta',
    ]);
    expect(links(render('  ', DEFAULT_TEACHER_ASSIGNMENT_SORT))).toEqual([
      '/edu/assignments/id-alpha',
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-beta',
    ]);
  });

  it('shows the no-results state instead of an empty list when a search matches nothing', () => {
    const html = render('fizyka kwantowa', DEFAULT_TEACHER_ASSIGNMENT_SORT);

    expect(html).toContain('Nie znaleziono kartkówek dla „fizyka kwantowa”');
    expect(html).toContain('Wyczyść filtry');
    expect(links(html)).toEqual([]);
  });

  it('sorts by newest, recently updated, oldest and both name directions', () => {
    expect(links(render('', TEACHER_ASSIGNMENT_SORT.newest))).toEqual([
      '/edu/assignments/id-alpha',
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-beta',
    ]);
    expect(links(render('', TEACHER_ASSIGNMENT_SORT.recentlyUpdated))).toEqual([
      '/edu/assignments/id-beta',
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-alpha',
    ]);
    expect(links(render('', TEACHER_ASSIGNMENT_SORT.oldest))).toEqual([
      '/edu/assignments/id-beta',
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-alpha',
    ]);
    expect(links(render('', TEACHER_ASSIGNMENT_SORT.nameAsc))).toEqual([
      '/edu/assignments/id-alpha',
      '/edu/assignments/id-beta',
      '/edu/assignments/id-gamma',
    ]);
    expect(links(render('', TEACHER_ASSIGNMENT_SORT.nameDesc))).toEqual([
      '/edu/assignments/id-gamma',
      '/edu/assignments/id-beta',
      '/edu/assignments/id-alpha',
    ]);
  });

  it('uses design-system badge tokens instead of raw palette classes', () => {
    const html = render('', DEFAULT_TEACHER_ASSIGNMENT_SORT);

    expect(html).toContain('data-slot="badge"');
    const publishedBadge =
      /<span[^>]*data-slot="badge"[^>]*>Opublikowane<\/span>/.exec(html)?.[0] ?? '';
    const draftBadge = /<span[^>]*data-slot="badge"[^>]*>Szkic<\/span>/.exec(html)?.[0] ?? '';
    expect(publishedBadge).toContain('bg-primary');
    expect(draftBadge).toContain('bg-secondary');
    expect(html).not.toContain('bg-green-');
    expect(html).not.toContain('bg-yellow-');
  });
});
