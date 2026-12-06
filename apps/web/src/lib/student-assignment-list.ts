import type { SortOption } from '@/lib/content-sort-options';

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

export interface StudentAssignmentListRow {
  title: string;
  description: string | null;
  deadline: string | null;
}

/**
 * The endpoint returns only the caller's rows, so search is the list's only
 * filter: a fragment of the title or the description, case-insensitive.
 */
export function filterStudentAssignments<T extends StudentAssignmentListRow>(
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
