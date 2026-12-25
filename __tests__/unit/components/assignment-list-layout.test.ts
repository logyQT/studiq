import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AssignmentListHeader,
  AssignmentListToolbar,
  AssignmentListToolbarSkeleton,
} from '@/components/assignments/assignment-list-shell';
import {
  StudentAssignmentList,
  type StudentAssignment,
} from '@/components/assignments/student-assignment-list';
import {
  TeacherAssignmentList,
  type TeacherAssignment,
} from '@/components/assignments/teacher-assignment-list';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

vi.mock('next/link', async () => {
  const { createElement: h } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      h('a', { href, ...rest }, children),
  };
});

function withIntl(node: ReactElement): string {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'pl', messages: pl, timeZone: 'UTC' }, node),
  );
}

function renderTeacher(): string {
  const assignment: TeacherAssignment = {
    id: 'teacher-1',
    title: 'Kartkówka',
    description: 'Opis',
    status: 'published',
    start_time: null,
    deadline: null,
    question_count: 2,
    total_points: 4,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
  };

  return withIntl(
    createElement(TeacherAssignmentList, {
      assignments: [assignment],
      search: '',
      sort: 'created_at:desc',
      status: 'all',
      onSearchChange: () => {},
      onSortChange: () => {},
      onStatusChange: () => {},
    }),
  );
}

function renderStudent(): string {
  const assignment: StudentAssignment = {
    id: 'student-1',
    title: 'Kartkówka',
    description: 'Opis',
    deadline: null,
    start_time: null,
    time_limit_min: null,
    question_count: 2,
    total_points: 4,
    show_results: true,
    max_attempts: 1,
    attempts_used: 0,
    attempt: null,
    last_completed_attempt: null,
  };

  return withIntl(
    createElement(StudentAssignmentList, {
      assignments: [assignment],
      search: '',
      sort: 'deadline:asc',
      status: 'all',
      onSearchChange: () => {},
      onSortChange: () => {},
      onStatusChange: () => {},
    }),
  );
}

describe('shared assignment list layout', () => {
  it('keeps the title on the left and the primary action visible on the right', () => {
    const markup = withIntl(
      createElement(AssignmentListHeader, {
        title: 'Kartkówki',
        action: createElement('a', { href: '/edu/assignments/new' }, 'Nowa kartkówka'),
      }),
    );

    expect(markup).toContain('justify-between');
    expect(markup).toContain('<h1');
    expect(markup.indexOf('Kartkówki')).toBeLessThan(markup.indexOf('Nowa kartkówka'));
    expect(markup).toContain('href="/edu/assignments/new"');
  });

  it('renders no subtitle under the shared assignment page title', () => {
    const markup = withIntl(createElement(AssignmentListHeader, { title: 'Kartkówki' }));

    expect(markup).toContain('Kartkówki');
    expect(markup).not.toContain('text-muted-foreground');
    expect(markup).not.toContain('<p');
  });

  it('drops both assignment list subtitle keys and renders the titles in both locales', () => {
    for (const messages of [en, pl]) {
      expect(messages.EduAssignmentsPage).not.toHaveProperty('subtitle');
      expect(messages.AppAssignmentsPage).not.toHaveProperty('subtitle');
    }

    for (const [locale, messages] of Object.entries({ en, pl })) {
      for (const namespace of ['EduAssignmentsPage', 'AppAssignmentsPage'] as const) {
        const t = createTranslator({ locale, messages, namespace });
        const title = t('title');

        expect(title, `${locale}:${namespace}.title`).not.toBe('title');
        expect(title, `${locale}:${namespace}.title`).not.toContain(namespace);
        expect(title.length, `${locale}:${namespace}.title`).toBeGreaterThan(0);
      }
    }
  });

  it('grows the search field in the shared toolbar row before the status and sort controls', () => {
    const markup = withIntl(
      createElement(AssignmentListToolbar, {
        search: '',
        onSearchChange: () => {},
        searchPlaceholder: 'Szukaj kartkówek...',
        clearSearchLabel: 'Wyczyść wyszukiwanie',
        status: 'all',
        onStatusChange: () => {},
        statusOptions: [
          { value: 'all', label: 'Wszystkie' },
          { value: 'published', label: 'Opublikowane' },
        ],
        statusLabel: 'Status',
        sort: 'created_at:desc',
        onSortChange: () => {},
        sortOptions: [{ value: 'created_at:desc', label: 'Od najnowszych' }],
        sortLabel: 'Sortowanie',
      }),
    );

    expect(markup).toContain('lg:basis-0');
    expect(markup).not.toContain('lg:max-w-md');
    expect(markup.indexOf('placeholder="Szukaj kartkówek..."')).toBeLessThan(
      markup.indexOf('aria-label="Status"'),
    );
    expect(markup.indexOf('aria-label="Status"')).toBeLessThan(
      markup.indexOf('aria-label="Sortowanie"'),
    );
  });

  it('keeps both assignment toolbars and their skeletons visible at mobile width', () => {
    const teacher = renderTeacher();
    const student = renderStudent();
    const skeleton = renderToStaticMarkup(createElement(AssignmentListToolbarSkeleton));

    for (const markup of [teacher, student, skeleton]) {
      expect(markup).not.toContain('max-sm:hidden');
    }
    expect(teacher).toContain('aria-label="Status"');
    expect(student).toContain('aria-label="Status"');
    expect(skeleton.match(/animate-pulse/g)).toHaveLength(3);
  });

  it('uses the same vertical stack spacing and keeps the student loading grid on the shared card grid', () => {
    const teacherPage = readFileSync(
      join(process.cwd(), 'apps/web/src/app/(frontend)/edu/assignments/assignments-client.tsx'),
      'utf8',
    );
    const studentPage = readFileSync(
      join(process.cwd(), 'apps/web/src/app/(frontend)/app/assignments/page.tsx'),
      'utf8',
    );

    expect(teacherPage).toContain('className="space-y-6"');
    expect(studentPage).toContain('className="space-y-6"');
    expect(teacherPage).not.toContain('space-y-8');
    expect(studentPage).not.toContain('space-y-8');
    expect(studentPage).toContain('<AssignmentListGrid');
    expect(studentPage).toContain('rounded-xl');
    expect(studentPage).not.toContain('lg:grid-cols-2');
  });

  it('defines the assignment filter and scheduled copy in both locales', () => {
    const studentKeys = [
      'filter_status_label',
      'filter_active',
      'filter_scheduled',
      'filter_closed',
      'filter_completed',
    ] as const;
    const teacherKeys = ['filter_status_label', 'scheduled', 'draft', 'published'] as const;

    for (const [locale, messages] of Object.entries({ en, pl })) {
      for (const key of studentKeys) {
        const message = (messages.AppAssignmentsPage as Record<string, string>)[key];
        expect(message, `${locale}:AppAssignmentsPage.${key}`).toBeTypeOf('string');
        expect(message, `${locale}:AppAssignmentsPage.${key}`).not.toHaveLength(0);
      }
      for (const key of teacherKeys) {
        const message = (messages.EduAssignmentsPage as Record<string, string>)[key];
        expect(message, `${locale}:EduAssignmentsPage.${key}`).toBeTypeOf('string');
        expect(message, `${locale}:EduAssignmentsPage.${key}`).not.toHaveLength(0);
      }
      expect(
        (messages.AppAssignmentsPage as Record<string, string>).scheduled_badge,
        `${locale}:scheduled_badge`,
      ).toBeTruthy();
      expect(messages.Common.common_all, `${locale}:Common.common_all`).toBeTruthy();
    }

    expect(en.AppAssignmentsPage.filter_active).toBe('Active');
    expect(pl.AppAssignmentsPage.filter_active).toBe('Aktywne');
    expect(en.EduAssignmentsPage.scheduled).toBe('Scheduled');
    expect(pl.EduAssignmentsPage.scheduled).toBe('Zaplanowane');
  });

  it('renders the same card anatomy and whole-card link for teacher and student rows', () => {
    const teacher = renderTeacher();
    const student = renderStudent();

    for (const markup of [teacher, student]) {
      expect(markup).toContain('data-slot="card"');
      expect(markup).toContain('rounded-xl border');
      expect(markup).toContain('p-5');
      expect(markup).toContain('text-base font-semibold leading-tight tracking-tight');
      expect(markup).toContain('hover:bg-accent/50');
      expect(markup).toContain('text-xs text-muted-foreground');
    }

    expect(teacher).toContain('href="/edu/assignments/teacher-1"');
    expect(student).toContain('href="/app/assignments/student-1"');
    expect(teacher.indexOf('href="/edu/assignments/teacher-1"')).toBeLessThan(
      teacher.indexOf('data-slot="card"'),
    );
    expect(student.indexOf('href="/app/assignments/student-1"')).toBeLessThan(
      student.indexOf('data-slot="card"'),
    );
  });

  it('uses the shared header and toolbar on both assignment screens', () => {
    const teacherPage = readFileSync(
      join(process.cwd(), 'apps/web/src/app/(frontend)/edu/assignments/assignments-client.tsx'),
      'utf8',
    );
    const studentPage = readFileSync(
      join(process.cwd(), 'apps/web/src/app/(frontend)/app/assignments/page.tsx'),
      'utf8',
    );
    const teacherList = readFileSync(
      join(process.cwd(), 'apps/web/src/components/assignments/teacher-assignment-list.tsx'),
      'utf8',
    );
    const studentList = readFileSync(
      join(process.cwd(), 'apps/web/src/components/assignments/student-assignment-list.tsx'),
      'utf8',
    );

    expect(teacherPage).toContain('<AssignmentListHeader');
    expect(teacherPage).toContain('action={');
    expect(teacherPage).not.toContain('ListPageHeader');
    expect(teacherPage).not.toMatch(/\bp-6\b/);
    expect(studentPage).toContain('<AssignmentListHeader');
    expect(teacherList).toContain('<AssignmentListFrame');
    expect(studentList).toContain('<AssignmentListFrame');
  });
});
