/** The three columns the groups list can order by. */
export type GroupSortKey = 'name' | 'members' | 'teachers';
export type GroupSortOrder = 'asc' | 'desc';

/** The fields the list derivation reads; the API row carries more. */
export interface GroupListRow {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  teacherCount: number;
}

/**
 * The groups table sizes its free-text column from content. Without a wrap rule
 * its min-content width is the longest unbroken run — a 158-character
 * description, a 65-character token — and that width travels up the shell's flex
 * chain, widening the page and pushing the toolbar's create action off-screen.
 * `wrap-anywhere` lets the browser break inside a word (so min-content is one
 * character, not one word) and `line-clamp-2` caps the row height; each cell
 * carries the full value in its `title`.
 */
export const GROUP_TEXT_CLASSES = 'line-clamp-2 wrap-anywhere';
/** The name/description cells inherit `whitespace-nowrap` from the shared table. */
export const GROUP_TEXT_CELL_CLASSES = 'whitespace-normal';

/** Case-insensitive compare that keeps accented Polish names in their alphabet. */
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/**
 * Name or description contains the query, case-insensitively. A blank query keeps
 * every row, so clearing the field restores the loaded list.
 */
export function filterGroups<T extends GroupListRow>(rows: readonly T[], query: string): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (needle === '') return [...rows];
  return rows.filter(
    (row) =>
      row.name.toLocaleLowerCase().includes(needle) ||
      (row.description?.toLocaleLowerCase().includes(needle) ?? false),
  );
}

function primaryCompare(a: GroupListRow, b: GroupListRow, sortBy: GroupSortKey): number {
  if (sortBy === 'name') return collator.compare(a.name, b.name);
  if (sortBy === 'members') return a.memberCount - b.memberCount;
  return a.teacherCount - b.teacherCount;
}

/**
 * Orders a copy of the rows. Equal primary values fall back to name, then id, so
 * two rows with the same count never trade places between renders.
 */
export function sortGroups<T extends GroupListRow>(
  rows: readonly T[],
  sortBy: GroupSortKey,
  order: GroupSortOrder,
): T[] {
  const direction = order === 'asc' ? 1 : -1;
  return [...rows].toSorted((a, b) => {
    const primary = direction * primaryCompare(a, b, sortBy);
    if (primary !== 0) return primary;
    const byName = collator.compare(a.name, b.name);
    if (byName !== 0) return byName;
    return a.id.localeCompare(b.id);
  });
}
