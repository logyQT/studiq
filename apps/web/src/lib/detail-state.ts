import { ApiError } from '@/lib/api';

type DetailState = 'loading' | 'not-found' | 'error' | 'ready';

interface DetailQuery {
  isLoading: boolean;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  hasData: boolean;
}

/**
 * What a screen for one item (a question bank, a quiz) may render.
 *
 * A rejected request is not a missing item: by default only a 404 means the id is unknown or
 * belongs to another organisation. Everything else (5xx, offline) keeps the retry state, otherwise
 * the screen would claim that an item does not exist when it could not be read. A screen that shows
 * a forbidden item as missing passes `missing` with 403 too. Data wins over a failed background
 * refetch so a transient error does not replace the item the user is working on. A pending query
 * that is not loading is paused while offline, so it keeps the retry state too.
 */
export function detailState(query: DetailQuery, missing: readonly number[] = [404]): DetailState {
  if (query.hasData) return 'ready';
  if (query.isLoading) return 'loading';
  if (query.isError) {
    const { error } = query;
    return error instanceof ApiError && missing.includes(error.status) ? 'not-found' : 'error';
  }
  if (query.isPending) return 'error';
  return 'not-found';
}
