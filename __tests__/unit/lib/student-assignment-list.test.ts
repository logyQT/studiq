import { describe, expect, it } from 'vitest';
import type {
  StudentAssignmentAttemptState,
  StudentAssignmentTiming,
} from '@/lib/assignment-attempts';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  DEFAULT_TEACHER_ASSIGNMENT_SORT,
  filterStudentAssignments,
  filterStudentAssignmentsByStatus,
  filterTeacherAssignments,
  filterTeacherAssignmentsByStatus,
  parseStudentAssignmentStatus,
  parseTeacherAssignmentStatus,
  STUDENT_ASSIGNMENT_SORT,
  STUDENT_ASSIGNMENT_STATUS_STORAGE_KEY,
  sortStudentAssignments,
  sortTeacherAssignments,
  studentAssignmentSortOptions,
  studentAssignmentStatusOptions,
  TEACHER_ASSIGNMENT_SORT,
  TEACHER_ASSIGNMENT_STATUS_STORAGE_KEY,
  teacherAssignmentSortOptions,
  teacherAssignmentState,
  teacherAssignmentStatusOptions,
  type StudentAssignmentListRow,
  type StudentAssignmentStatus,
  type TeacherAssignmentStatus,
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
  start_time: string | null = null,
) => ({ title, description, status, start_time, deadline: null, created_at, updated_at });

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

describe('assignment status persistence', () => {
  it('stores each list under its own localStorage key', () => {
    expect(STUDENT_ASSIGNMENT_STATUS_STORAGE_KEY).toBe('app_assignments_status_v1');
    expect(TEACHER_ASSIGNMENT_STATUS_STORAGE_KEY).toBe('edu_assignments_status_v1');
  });

  it('accepts every valid student status and falls back to all for anything else', () => {
    for (const status of [
      'all',
      'active',
      'scheduled',
      'closed',
      'completed',
    ] as const satisfies readonly StudentAssignmentStatus[]) {
      expect(parseStudentAssignmentStatus(status)).toBe(status);
    }

    for (const value of ['unknown', '', 42, {}, [], null, true]) {
      expect(parseStudentAssignmentStatus(value)).toBe('all');
    }
  });

  it('accepts every valid teacher status and falls back to all for anything else', () => {
    for (const status of [
      'all',
      'draft',
      'scheduled',
      'published',
    ] as const satisfies readonly TeacherAssignmentStatus[]) {
      expect(parseTeacherAssignmentStatus(status)).toBe(status);
    }

    for (const value of ['unknown', '', 42, {}, [], null, true]) {
      expect(parseTeacherAssignmentStatus(value)).toBe('all');
    }
  });
});

function studentFilterRow(
  id: string,
  overrides: Partial<StudentAssignmentAttemptState> = {},
  timing: Partial<StudentAssignmentTiming> = {},
): StudentAssignmentListRow &
  StudentAssignmentAttemptState &
  StudentAssignmentTiming & {
    id: string;
  } {
  return {
    id,
    title: id,
    description: null,
    deadline: LATER,
    start_time: null,
    max_attempts: 2,
    attempts_used: 0,
    attempt: null,
    last_completed_attempt: null,
    ...timing,
    ...overrides,
  };
}

describe('filterStudentAssignmentsByStatus', () => {
  const now = new Date('2026-12-02T10:00:00.000Z');
  const runningAttempt = {
    id: 'attempt-running',
    score: 0,
    total_questions: 1,
    total_points: 1,
    completed_at: null,
    expired_at: null,
    started_at: SOON,
  };
  const pending = studentFilterRow('pending');
  const inProgress = studentFilterRow('in-progress', { attempt: runningAttempt });
  const scheduled = studentFilterRow('scheduled', {}, { start_time: LATER });
  const closed = studentFilterRow('closed', {}, { deadline: SOON });
  const completed = studentFilterRow('completed', { max_attempts: 1, attempts_used: 1 });
  const rows = [pending, inProgress, scheduled, closed, completed];

  it('keeps every row for the default all status', () => {
    expect(filterStudentAssignmentsByStatus(rows, 'all', now).map((r) => r.id)).toEqual([
      'pending',
      'in-progress',
      'scheduled',
      'closed',
      'completed',
    ]);
  });

  it('puts pending and in-progress rows in active and no other bucket', () => {
    expect(filterStudentAssignmentsByStatus(rows, 'active', now).map((r) => r.id)).toEqual([
      'pending',
      'in-progress',
    ]);
  });

  it('maps each explicit status option to one bucket', () => {
    expect(filterStudentAssignmentsByStatus(rows, 'scheduled', now).map((r) => r.id)).toEqual([
      'scheduled',
    ]);
    expect(filterStudentAssignmentsByStatus(rows, 'closed', now).map((r) => r.id)).toEqual([
      'closed',
    ]);
    expect(filterStudentAssignmentsByStatus(rows, 'completed', now).map((r) => r.id)).toEqual([
      'completed',
    ]);
  });
});

describe('teacher status classification and filter', () => {
  const now = new Date('2026-12-02T10:00:00.000Z');
  const future = '2026-12-05T10:00:00.000Z';
  const past = '2026-12-01T10:00:00.000Z';

  it('classifies draft, scheduled and published rows from status and start time', () => {
    expect(teacherAssignmentState({ status: 'draft', start_time: future }, now)).toBe('draft');
    expect(teacherAssignmentState({ status: 'published', start_time: future }, now)).toBe(
      'scheduled',
    );
    expect(teacherAssignmentState({ status: 'published', start_time: past }, now)).toBe(
      'published',
    );
    expect(teacherAssignmentState({ status: 'published', start_time: null }, now)).toBe(
      'published',
    );
    expect(teacherAssignmentState({ status: 'published', start_time: 'not-a-date' }, now)).toBe(
      'published',
    );
    expect(teacherAssignmentState({ status: 'cancelled', start_time: future }, now)).toBe(
      'published',
    );
  });

  it('filters teacher rows by draft, scheduled and published buckets', () => {
    const draft = teacherRow('Draft', '2026-12-03T10:00:00Z', null, 'draft');
    const scheduled = teacherRow(
      'Scheduled',
      '2026-12-04T10:00:00Z',
      null,
      'published',
      null,
      future,
    );
    const published = teacherRow(
      'Published',
      '2026-12-01T10:00:00Z',
      null,
      'published',
      null,
      past,
    );
    const undated = teacherRow('Undated', '2026-12-05T10:00:00Z', null);
    const rows = [draft, scheduled, published, undated];

    expect(filterTeacherAssignmentsByStatus(rows, 'all', now)).toEqual(rows);
    expect(filterTeacherAssignmentsByStatus(rows, 'draft', now)).toEqual([draft]);
    expect(filterTeacherAssignmentsByStatus(rows, 'scheduled', now)).toEqual([scheduled]);
    expect(filterTeacherAssignmentsByStatus(rows, 'published', now)).toEqual([published, undated]);
  });

  it('offers the Common all label and the list’s own options in order', () => {
    const labels: Record<string, string> = {
      common_all: 'Common.all',
    };
    const t = (key: string) => labels[key] ?? key;
    const tCommon = (key: string) => labels[key] ?? key;

    expect(studentAssignmentStatusOptions(t, tCommon)).toEqual([
      { value: 'all', label: 'Common.all' },
      { value: 'active', label: 'filter_active' },
      { value: 'scheduled', label: 'filter_scheduled' },
      { value: 'closed', label: 'filter_closed' },
      { value: 'completed', label: 'filter_completed' },
    ]);
    expect(teacherAssignmentStatusOptions(t, tCommon)).toEqual([
      { value: 'all', label: 'Common.all' },
      { value: 'draft', label: 'draft' },
      { value: 'scheduled', label: 'scheduled' },
      { value: 'published', label: 'published' },
    ]);
  });
});
