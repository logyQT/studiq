import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  filterStudentAssignments,
  STUDENT_ASSIGNMENT_SORT,
  sortStudentAssignments,
  studentAssignmentSortOptions,
} from '@/lib/student-assignment-list';

const row = (title: string, deadline: string | null, description: string | null = null) => ({
  title,
  description,
  deadline,
});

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
