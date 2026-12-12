import { isRecord } from '@/lib/unknown-value';

/** The filter dimensions a collection screen persists between visits. */
export interface PersistedCollectionFilters {
  owner: string;
  groupIds: string[];
  sortBy: string;
  sortOrder: string;
}

export const DEFAULT_COLLECTION_FILTERS: PersistedCollectionFilters = {
  owner: 'all',
  groupIds: [],
  sortBy: 'created_at',
  sortOrder: 'desc',
};

/**
 * Reads the persisted blob defensively. `localStorage` outlives a deploy and is
 * hand-editable, so a structurally wrong entry — `groupIds` as a string, an
 * unknown owner, a missing key — must degrade to the defaults instead of
 * reaching `groupIds.filter()` and taking the route into the error boundary.
 */
export function normaliseCollectionFilters(value: unknown): PersistedCollectionFilters {
  if (!isRecord(value)) return DEFAULT_COLLECTION_FILTERS;

  const { owner, groupIds, sortBy, sortOrder } = value;
  return {
    owner: owner === 'mine' ? 'mine' : 'all',
    groupIds: Array.isArray(groupIds)
      ? groupIds.filter((id): id is string => typeof id === 'string')
      : [],
    sortBy:
      typeof sortBy === 'string' && sortBy.length > 0 ? sortBy : DEFAULT_COLLECTION_FILTERS.sortBy,
    sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
  };
}

/** The row fields a client-side collection filters and sorts on. */
export interface ClientCollectionRow {
  name: string;
  createdBy: string | null | undefined;
  createdAt: string;
  updatedAt: string | null | undefined;
}

interface ClientCollectionQuery {
  query?: string;
  owner?: string;
  sortBy?: string;
  sortOrder?: string;
  /** The signed-in user, for the `mine` scope. */
  userId?: string | null;
}

/**
 * Filters and sorts a whole collection in the browser. It backs a collection
 * whose endpoint has no query contract — `/api/v1/teacher/quizzes` answers the
 * caller's rows and ignores params — so the quiz library gets the same search,
 * scope and sort as the deck and bank screens without an API change.
 */
export function filterCollectionRows<T>(
  rows: readonly T[],
  {
    query = '',
    owner = 'all',
    sortBy = 'created_at',
    sortOrder = 'desc',
    userId,
  }: ClientCollectionQuery,
  read: (row: T) => ClientCollectionRow,
): T[] {
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    const values = read(row);
    if (needle && !values.name.toLowerCase().includes(needle)) return false;
    // `mine` is a real filter for an organization-scope caller; a caller whose
    // rows are already scoped to their author sees the same set either way.
    if (owner === 'mine' && values.createdBy !== userId) return false;
    return true;
  });

  const direction = sortOrder === 'asc' ? 1 : -1;

  return filtered.toSorted((left, right) => {
    const a = read(left);
    const b = read(right);
    if (sortBy === 'name') return a.name.localeCompare(b.name) * direction;
    const leftDate = sortBy === 'updated_at' ? (a.updatedAt ?? a.createdAt) : a.createdAt;
    const rightDate = sortBy === 'updated_at' ? (b.updatedAt ?? b.createdAt) : b.createdAt;
    return leftDate.localeCompare(rightDate) * direction;
  });
}
