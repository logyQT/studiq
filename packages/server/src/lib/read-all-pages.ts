import type { PostgrestError } from '@supabase/supabase-js';
import { type ServiceResult, success } from '@studiq/server/lib/service-result';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';

/** PostgREST `max_rows`: one answer holds no more rows than this. */
const PAGE_SIZE = 1000;

/**
 * All rows of a query, not only the first `max_rows`. `readPage` gets an inclusive range and must
 * order by a unique key. The read ends at an empty page and advances by the rows received, so a
 * server with a smaller `max_rows` still gives every row.
 */
export async function readAllPages<T>(
  readPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: PostgrestError | null }>,
): Promise<ServiceResult<T[]>> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await readPage(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) return toDbFailure(error);
    if (!data?.length) return success(rows);
    rows.push(...data);
  }
}
