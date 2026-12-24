import type { SortOption } from '@/lib/content-sort-options';
import {
  type StudentAssignmentAttemptState,
  type StudentAssignmentTiming,
  studentAssignmentBucket,
} from '@/lib/assignment-attempts';

/**
 * The orders the student assignment list offers, as `sortBy:sortOrder`.
 * The server lists by `deadline` ascending, so the default keeps that order.
 */
export const STUDENT_ASSIGNMENT_SORT = {
  deadlineNearest: 'deadline:asc',
  deadlineFurthest: 'deadline:desc',
  titleAsc: 'title:asc',
} as const;

export const DEFAULT_STUDENT_ASSIGNMENT_SORT = STUDENT_ASSIGNMENT_SORT.deadlineNearest;

export interface AssignmentStatusOption {
  value: string;
  label: string;
}

/** The section headings of the student assignment list, in render order. */
export const STUDENT_ASSIGNMENT_SECTION_ORDER = [
  'inProgress',
  'pending',
  'scheduled',
  'closed',
  'completed',
] as const;

export type StudentAssignmentSection = (typeof STUDENT_ASSIGNMENT_SECTION_ORDER)[number];

export const STUDENT_ASSIGNMENT_STATUS_STORAGE_KEY = 'app_assignments_status_v1';
export const DEFAULT_STUDENT_ASSIGNMENT_STATUS = 'all' as const;

export type StudentAssignmentStatus = 'all' | 'active' | 'scheduled' | 'closed' | 'completed';

/** Keeps only the persisted status values the student list understands. */
export function parseStudentAssignmentStatus(value: unknown): StudentAssignmentStatus {
  switch (value) {
    case 'active':
    case 'scheduled':
    case 'closed':
    case 'completed':
      return value;
    default:
      return DEFAULT_STUDENT_ASSIGNMENT_STATUS;
  }
}

export function studentAssignmentStatusOptions(
  t: (key: string) => string,
  tCommon: (key: string) => string,
): AssignmentStatusOption[] {
  return [
    { value: DEFAULT_STUDENT_ASSIGNMENT_STATUS, label: tCommon('common_all') },
    { value: 'active', label: t('filter_active') },
    { value: 'scheduled', label: t('filter_scheduled') },
    { value: 'closed', label: t('filter_closed') },
    { value: 'completed', label: t('filter_completed') },
  ];
}

export interface AssignmentSearchRow {
  title: string;
  description: string | null;
}

/**
 * The endpoint returns only the caller's rows, so search is the list's only
 * filter: a fragment of the title or the description, case-insensitive.
 */
function filterAssignmentRows<T extends AssignmentSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();

  if (!needle) return [...rows];

  return rows.filter(
    (row) =>
      row.title.toLowerCase().includes(needle) ||
      (row.description?.toLowerCase().includes(needle) ?? false),
  );
}

export interface StudentAssignmentListRow extends AssignmentSearchRow {
  deadline: string | null;
}

export function filterStudentAssignments<T extends StudentAssignmentListRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterAssignmentRows(rows, query);
}

export function filterStudentAssignmentsByStatus<
  T extends StudentAssignmentListRow & StudentAssignmentAttemptState & StudentAssignmentTiming,
>(rows: readonly T[], status: StudentAssignmentStatus, now: Date): T[] {
  if (status === 'all') return [...rows];

  if (status === 'active') {
    return rows.filter((row) => {
      const bucket = studentAssignmentBucket(row, now);
      return bucket === 'pending' || bucket === 'inProgress';
    });
  }

  return rows.filter((row) => studentAssignmentBucket(row, now) === status);
}

/** A row without a deadline has no position in either deadline order. */
function deadlineTime(row: StudentAssignmentListRow): number | null {
  if (!row.deadline) return null;

  const time = Date.parse(row.deadline);

  return Number.isFinite(time) ? time : null;
}

/** Orders one status section; grouping never changes. */
export function sortStudentAssignments<T extends StudentAssignmentListRow>(
  rows: readonly T[],
  sort: string,
): T[] {
  if (sort === STUDENT_ASSIGNMENT_SORT.titleAsc) {
    return rows.toSorted((a, b) => a.title.localeCompare(b.title));
  }

  const furthestFirst = sort === STUDENT_ASSIGNMENT_SORT.deadlineFurthest;

  return rows.toSorted((a, b) => {
    const left = deadlineTime(a);
    const right = deadlineTime(b);

    // A row without a deadline stays last in both directions.
    if (left === null || right === null) {
      if (left === right) return 0;
      return left === null ? 1 : -1;
    }

    return furthestFirst ? right - left : left - right;
  });
}

export function studentAssignmentSortOptions(t: (key: string) => string): SortOption[] {
  return [
    { value: STUDENT_ASSIGNMENT_SORT.deadlineNearest, label: t('sort_deadline_asc') },
    { value: STUDENT_ASSIGNMENT_SORT.deadlineFurthest, label: t('sort_deadline_desc') },
    { value: STUDENT_ASSIGNMENT_SORT.titleAsc, label: t('sort_title_asc') },
  ];
}

/**
 * The orders the teacher assignment list offers, as `sortBy:sortOrder`.
 * The server lists by `created_at` descending, so the default keeps that order.
 */
export const TEACHER_ASSIGNMENT_SORT = {
  newest: 'created_at:desc',
  recentlyUpdated: 'updated_at:desc',
  oldest: 'created_at:asc',
  nameAsc: 'title:asc',
  nameDesc: 'title:desc',
} as const;

export const DEFAULT_TEACHER_ASSIGNMENT_SORT = TEACHER_ASSIGNMENT_SORT.newest;

export interface TeacherAssignmentListRow extends AssignmentSearchRow {
  status: string;
  start_time: string | null;
  deadline: string | null;
  created_at: string | null;
  updated_at?: string | null;
}

export const TEACHER_ASSIGNMENT_STATUS_STORAGE_KEY = 'edu_assignments_status_v1';
export const DEFAULT_TEACHER_ASSIGNMENT_STATUS = 'all' as const;

export type TeacherAssignmentStatus = 'all' | 'draft' | 'scheduled' | 'published';
export type TeacherAssignmentState = 'draft' | 'scheduled' | 'published';

/** Keeps only the persisted status values the teacher list understands. */
export function parseTeacherAssignmentStatus(value: unknown): TeacherAssignmentStatus {
  switch (value) {
    case 'draft':
    case 'scheduled':
    case 'published':
      return value;
    default:
      return DEFAULT_TEACHER_ASSIGNMENT_STATUS;
  }
}

/** Draft when stored as draft; scheduled when published with a valid future start time. */
export function teacherAssignmentState(
  row: Pick<TeacherAssignmentListRow, 'status' | 'start_time'>,
  now: Date,
): TeacherAssignmentState {
  if (row.status === 'draft') return 'draft';

  if (row.status === 'published' && row.start_time) {
    const start = Date.parse(row.start_time);
    if (Number.isFinite(start) && start > now.getTime()) return 'scheduled';
  }

  return 'published';
}

export function filterTeacherAssignments<T extends AssignmentSearchRow>(
  rows: readonly T[],
  query: string,
): T[] {
  return filterAssignmentRows(rows, query);
}

export function filterTeacherAssignmentsByStatus<T extends TeacherAssignmentListRow>(
  rows: readonly T[],
  status: TeacherAssignmentStatus,
  now: Date,
): T[] {
  if (status === 'all') return [...rows];
  return rows.filter((row) => teacherAssignmentState(row, now) === status);
}

export function teacherAssignmentStatusOptions(
  t: (key: string) => string,
  tCommon: (key: string) => string,
): AssignmentStatusOption[] {
  return [
    { value: DEFAULT_TEACHER_ASSIGNMENT_STATUS, label: tCommon('common_all') },
    { value: 'draft', label: t('draft') },
    { value: 'scheduled', label: t('scheduled') },
    { value: 'published', label: t('published') },
  ];
}

function rowTimestamp(value: string | null | undefined): number | null {
  const time = Date.parse(String(value));

  return Number.isFinite(time) ? time : null;
}

/** Orders the teacher list by create date, update date or title; undated rows stay last. */
export function sortTeacherAssignments<T extends TeacherAssignmentListRow>(
  rows: readonly T[],
  sort: string,
): T[] {
  if (sort === TEACHER_ASSIGNMENT_SORT.nameAsc) {
    return rows.toSorted((a, b) => a.title.localeCompare(b.title));
  }

  if (sort === TEACHER_ASSIGNMENT_SORT.nameDesc) {
    return rows.toSorted((a, b) => b.title.localeCompare(a.title));
  }

  const field = sort === TEACHER_ASSIGNMENT_SORT.recentlyUpdated ? 'updated_at' : 'created_at';
  const ascending = sort === TEACHER_ASSIGNMENT_SORT.oldest;

  return rows.toSorted((a, b) => {
    const left = rowTimestamp(a[field]);
    const right = rowTimestamp(b[field]);

    if (left === null || right === null) {
      if (left === right) return 0;
      return left === null ? 1 : -1;
    }

    return ascending ? left - right : right - left;
  });
}

export function teacherAssignmentSortOptions(t: (key: string) => string): SortOption[] {
  return [
    { value: TEACHER_ASSIGNMENT_SORT.newest, label: t('sort_newest') },
    { value: TEACHER_ASSIGNMENT_SORT.recentlyUpdated, label: t('sort_recent') },
    { value: TEACHER_ASSIGNMENT_SORT.oldest, label: t('sort_oldest') },
    { value: TEACHER_ASSIGNMENT_SORT.nameAsc, label: t('sort_name_asc') },
    { value: TEACHER_ASSIGNMENT_SORT.nameDesc, label: t('sort_name_desc') },
  ];
}
