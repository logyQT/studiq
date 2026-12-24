import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  DEFAULT_TEACHER_ASSIGNMENT_SORT,
  filterStudentAssignments,
  filterTeacherAssignments,
  STUDENT_ASSIGNMENT_SORT,
  sortStudentAssignments,
  sortTeacherAssignments,
  studentAssignmentSortOptions,
  TEACHER_ASSIGNMENT_SORT,
  teacherAssignmentSortOptions,
} from '@/lib/student-assignment-list';

const row = (title: string, deadline: string | null, description: string | null = null) => ({
  title,
  description,
  deadline,
});

const teacherRow = (
  title: string,
  created_at: string | null,
  updated_at: string | null,
  status = 'published',
  description: string | null = null,
) => ({ title, description, status, deadline: null, created_at, updated_at });

const SOON = '2026-12-01T10:00:00.000Z';
const LATER = '2026-12-05T10:00:00.000Z';

describe('filterStudentAssignments', () => {
  const rows = [
    row('Kartkówka z algebry', SOON, 'Równania liniowe'),
    row('Sprawdzian z geometrii', LATER, 'Kąty i trójkąty'),
  ];

  it('returns every row for a blank or whitespace-only search', () => {
    expect(filterStudentAssignments(rows, '')).toEqual(rows);
    expect(filterStudentAssignments(rows, '   ')).toEqual(rows);
  });

  it('matches a title fragment regardless of case', () => {
    expect(filterStudentAssignments(rows, 'ALGEBRY')).toEqual([rows[0]]);
  });

  it('matches a description fragment', () => {
    expect(filterStudentAssignments(rows, 'trójkąty')).toEqual([rows[1]]);
  });

  it('drops every row when neither title nor description matches', () => {
    expect(filterStudentAssignments(rows, 'fizyka')).toEqual([]);
  });

  it('trims the fragment before it matches', () => {
    expect(filterStudentAssignments(rows, '  geometrii  ')).toEqual([rows[1]]);
  });
});

describe('sortStudentAssignments', () => {
  const soon = row('Zadanie B', SOON);
  const later = row('Zadanie A', LATER);
  const undated = row('Zadanie C', null);

  it('lists the nearest deadline first by default', () => {
    expect(DEFAULT_STUDENT_ASSIGNMENT_SORT).toBe(STUDENT_ASSIGNMENT_SORT.deadlineNearest);
    expect(sortStudentAssignments([later, soon], DEFAULT_STUDENT_ASSIGNMENT_SORT)).toEqual([
      soon,
      later,
    ]);
  });

  it('lists the furthest deadline first on request', () => {
    expect(sortStudentAssignments([soon, later], STUDENT_ASSIGNMENT_SORT.deadlineFurthest)).toEqual(
      [later, soon],
    );
  });

  it('keeps a row without a deadline last in both deadline orders', () => {
    expect(
      sortStudentAssignments([undated, later, soon], STUDENT_ASSIGNMENT_SORT.deadlineNearest),
    ).toEqual([soon, later, undated]);
    expect(
      sortStudentAssignments([undated, later, soon], STUDENT_ASSIGNMENT_SORT.deadlineFurthest),
    ).toEqual([later, soon, undated]);
  });

  it('orders by title A-Z on request', () => {
    expect(
      sortStudentAssignments([soon, later, undated], STUDENT_ASSIGNMENT_SORT.titleAsc),
    ).toEqual([later, soon, undated]);
  });

  it('leaves its input untouched', () => {
    const rows = [later, soon];
    sortStudentAssignments(rows, STUDENT_ASSIGNMENT_SORT.titleAsc);
    expect(rows).toEqual([later, soon]);
  });
});

describe('teacher assignment filter and sort', () => {
  const draft = teacherRow(
    'Kartkówka z algebry',
    '2026-12-03T10:00:00Z',
    '2026-12-03T10:00:00Z',
    'draft',
    'Równania liniowe',
  );
  const updated = teacherRow(
    'Sprawdzian z geometrii',
    '2026-12-01T10:00:00Z',
    '2026-12-10T10:00:00Z',
    'published',
    'Kąty i trójkąty',
  );
  const middle = teacherRow('Zadanie z fizyki', '2026-12-02T10:00:00Z', '2026-12-04T10:00:00Z');

  it('matches a teacher title or description fragment regardless of case and keeps draft rows', () => {
    expect(filterTeacherAssignments([draft, updated, middle], 'ALGEBRY')).toEqual([draft]);
    expect(filterTeacherAssignments([draft, updated, middle], 'trójkąty')).toEqual([updated]);
    expect(filterTeacherAssignments([draft, updated, middle], 'fizyki')).toEqual([middle]);
    expect(filterTeacherAssignments([draft, updated, middle], '  ')).toEqual([
      draft,
      updated,
      middle,
    ]);
    expect(filterTeacherAssignments([draft, updated, middle], 'nie ma')).toEqual([]);
  });

  it('orders by created date, updated date and title while keeping every row including drafts', () => {
    expect(DEFAULT_TEACHER_ASSIGNMENT_SORT).toBe(TEACHER_ASSIGNMENT_SORT.newest);
    expect(
      sortTeacherAssignments([updated, draft, middle], DEFAULT_TEACHER_ASSIGNMENT_SORT),
    ).toEqual([draft, middle, updated]);
    expect(
      sortTeacherAssignments([draft, updated, middle], TEACHER_ASSIGNMENT_SORT.recentlyUpdated),
    ).toEqual([updated, middle, draft]);
    expect(
      sortTeacherAssignments([draft, updated, middle], TEACHER_ASSIGNMENT_SORT.oldest),
    ).toEqual([updated, middle, draft]);
    expect(
      sortTeacherAssignments([draft, updated, middle], TEACHER_ASSIGNMENT_SORT.nameAsc),
    ).toEqual([draft, updated, middle]);
    expect(
      sortTeacherAssignments([draft, updated, middle], TEACHER_ASSIGNMENT_SORT.nameDesc),
    ).toEqual([middle, updated, draft]);
  });

  it('keeps a teacher row without a date last and leaves the input untouched', () => {
    const undated = teacherRow('Bez daty', null, null);
    const rows = [undated, updated, draft];
    expect(sortTeacherAssignments(rows, TEACHER_ASSIGNMENT_SORT.newest)).toEqual([
      draft,
      updated,
      undated,
    ]);
    expect(sortTeacherAssignments(rows, TEACHER_ASSIGNMENT_SORT.oldest)).toEqual([
      updated,
      draft,
      undated,
    ]);
    expect(rows).toEqual([undated, updated, draft]);
  });

  it('offers the shared Common sort labels', () => {
    const labels: Record<string, string> = {
      sort_newest: 'Newest First',
      sort_recent: 'Recently Updated',
      sort_oldest: 'Oldest First',
      sort_name_asc: 'Name (A-Z)',
      sort_name_desc: 'Name (Z-A)',
    };

    expect(teacherAssignmentSortOptions((key) => labels[key] ?? key)).toEqual([
      { value: TEACHER_ASSIGNMENT_SORT.newest, label: 'Newest First' },
      { value: TEACHER_ASSIGNMENT_SORT.recentlyUpdated, label: 'Recently Updated' },
      { value: TEACHER_ASSIGNMENT_SORT.oldest, label: 'Oldest First' },
      { value: TEACHER_ASSIGNMENT_SORT.nameAsc, label: 'Name (A-Z)' },
      { value: TEACHER_ASSIGNMENT_SORT.nameDesc, label: 'Name (Z-A)' },
    ]);
  });
});

describe('studentAssignmentSortOptions', () => {
  it('offers the three orders with the list’s own labels', () => {
    const labels: Record<string, string> = {
      sort_deadline_asc: 'Termin: najbliższy',
      sort_deadline_desc: 'Termin: najdalszy',
      sort_title_asc: 'Nazwa (A-Z)',
    };

    expect(studentAssignmentSortOptions((key) => labels[key] ?? key)).toEqual([
      { value: STUDENT_ASSIGNMENT_SORT.deadlineNearest, label: 'Termin: najbliższy' },
      { value: STUDENT_ASSIGNMENT_SORT.deadlineFurthest, label: 'Termin: najdalszy' },
      { value: STUDENT_ASSIGNMENT_SORT.titleAsc, label: 'Nazwa (A-Z)' },
    ]);
  });
});
