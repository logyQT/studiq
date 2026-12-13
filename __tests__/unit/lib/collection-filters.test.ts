import {
  DEFAULT_COLLECTION_FILTERS,
  filterCollectionRows,
  normaliseCollectionFilters,
} from '@/lib/collection-filters';
import { describe, expect, it } from 'vitest';

/**
 * The filter blob lives in `localStorage`, so it outlives a deploy and can be
 * edited by hand. Every shape below reached the frame at some point; the string
 * `groupIds` threw `TypeError: … .filter is not a function` and took the bank list
 * into the error boundary on every reload.
 */
describe('normaliseCollectionFilters', () => {
  it('keeps a well-formed blob', () => {
    expect(
      normaliseCollectionFilters({
        owner: 'mine',
        groupIds: ['g-1', 'g-2'],
        sortBy: 'name',
        sortOrder: 'asc',
      }),
    ).toEqual({ owner: 'mine', groupIds: ['g-1', 'g-2'], sortBy: 'name', sortOrder: 'asc' });
  });

  it('falls back to no groups when groupIds is not an array', () => {
    expect(normaliseCollectionFilters({ owner: 'all', groupIds: 'abc' }).groupIds).toEqual([]);
  });

  it('drops non-string ids from an array', () => {
    expect(normaliseCollectionFilters({ groupIds: ['g-1', 42, null] }).groupIds).toEqual(['g-1']);
  });

  it('accepts only the owner values the API understands', () => {
    expect(normaliseCollectionFilters({ owner: 'everyone' }).owner).toBe('all');
    expect(normaliseCollectionFilters({ owner: 'mine' }).owner).toBe('mine');
  });

  it('fills every missing key from the defaults', () => {
    expect(normaliseCollectionFilters({})).toEqual(DEFAULT_COLLECTION_FILTERS);
  });

  it('falls back to the defaults for anything that is not a filter blob', () => {
    // `usePersistedState` already swallows an unparseable entry; a parsed non-object
    // (a stray string, a number, an array) must be just as inert.
    for (const value of ['{"owner":"mine"', 'mine', 42, null, [], true]) {
      expect(normaliseCollectionFilters(value)).toEqual(DEFAULT_COLLECTION_FILTERS);
    }
  });
});

interface Row {
  id: string;
  name: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

const readRow = (row: Row) => ({
  name: row.name,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Deliberately not in any sorted order, so every sort must be observable. */
const ROWS: Row[] = [
  {
    id: 'beta',
    name: 'Beta',
    created_by: 'teacher-1',
    created_at: '2026-01-02T10:00:00.000Z',
    updated_at: '2026-03-01T10:00:00.000Z',
  },
  {
    id: 'alpha',
    name: 'Alpha',
    created_by: 'teacher-2',
    created_at: '2026-01-03T10:00:00.000Z',
    updated_at: '2026-02-01T10:00:00.000Z',
  },
  {
    id: 'gamma',
    name: 'Gamma',
    created_by: 'teacher-1',
    created_at: '2026-01-01T10:00:00.000Z',
    updated_at: '2026-04-01T10:00:00.000Z',
  },
];

const ids = (rows: Row[]) => rows.map((row) => row.id);

/**
 * The client-side source of the quiz library (#1844): its endpoint ignores
 * query params, so search, scope and sort are applied here instead of on the
 * server. Each test pins one dimension the deck and bank toolbars offer.
 */
describe('filterCollectionRows', () => {
  it('narrows by name, ignoring case and surrounding whitespace', () => {
    expect(ids(filterCollectionRows(ROWS, { query: '  AL ' }, readRow))).toEqual(['alpha']);
  });

  it('restores every row when the search is cleared', () => {
    // The default sort is the newest first, so the list keeps its order.
    expect(ids(filterCollectionRows(ROWS, { query: '   ' }, readRow))).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
  });

  it('keeps only the caller’s rows for the mine scope', () => {
    expect(
      ids(filterCollectionRows(ROWS, { owner: 'mine', userId: 'teacher-1' }, readRow)),
    ).toEqual(['beta', 'gamma']);
  });

  it('keeps every row for the all scope', () => {
    expect(ids(filterCollectionRows(ROWS, { owner: 'all', userId: 'teacher-1' }, readRow))).toEqual(
      ['alpha', 'beta', 'gamma'],
    );
  });

  it('sorts by name in both directions', () => {
    expect(ids(filterCollectionRows(ROWS, { sortBy: 'name', sortOrder: 'asc' }, readRow))).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    expect(ids(filterCollectionRows(ROWS, { sortBy: 'name', sortOrder: 'desc' }, readRow))).toEqual(
      ['gamma', 'beta', 'alpha'],
    );
  });

  it('sorts by creation and update date in both directions', () => {
    expect(
      ids(filterCollectionRows(ROWS, { sortBy: 'created_at', sortOrder: 'asc' }, readRow)),
    ).toEqual(['gamma', 'beta', 'alpha']);
    expect(
      ids(filterCollectionRows(ROWS, { sortBy: 'created_at', sortOrder: 'desc' }, readRow)),
    ).toEqual(['alpha', 'beta', 'gamma']);
    expect(
      ids(filterCollectionRows(ROWS, { sortBy: 'updated_at', sortOrder: 'asc' }, readRow)),
    ).toEqual(['alpha', 'beta', 'gamma']);
    expect(
      ids(filterCollectionRows(ROWS, { sortBy: 'updated_at', sortOrder: 'desc' }, readRow)),
    ).toEqual(['gamma', 'beta', 'alpha']);
  });

  it('falls back to the creation date for a sort key the API knows nothing about', () => {
    expect(
      ids(filterCollectionRows(ROWS, { sortBy: 'points', sortOrder: 'asc' }, readRow)),
    ).toEqual(['gamma', 'beta', 'alpha']);
  });

  it('applies the search and the mine scope together', () => {
    expect(
      ids(filterCollectionRows(ROWS, { query: 'm', owner: 'mine', userId: 'teacher-1' }, readRow)),
    ).toEqual(['gamma']);
  });
});
