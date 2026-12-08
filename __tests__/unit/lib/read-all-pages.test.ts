import { PostgrestError } from '@supabase/supabase-js';
import { readAllPages } from '@studiq/server/lib/read-all-pages';
import { describe, expect, it, vi } from 'vitest';

/** A table of `total` rows behind a server that answers `maxRows` at most. */
const table = (total: number, maxRows = 1000) => {
  const rows = Array.from({ length: total }, (_, i) => i);
  return vi.fn((from: number, to: number) =>
    Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + maxRows)), error: null }),
  );
};

describe('readAllPages', () => {
  it.each([
    [0, 1000],
    [7, 1000],
    [1001, 1000],
    [2500, 1000],
    [1200, 500],
  ])('reads all of %i rows when the server gives %i at most', async (total, maxRows) => {
    const result = await readAllPages(table(total, maxRows));

    expect(result.success && result.data).toEqual(Array.from({ length: total }, (_, i) => i));
  });

  it('fails when a later page fails', async () => {
    const error = new PostgrestError({ message: 'boom', details: '', hint: '', code: 'XX000' });
    const readPage = vi
      .fn()
      .mockResolvedValueOnce({ data: [1], error: null })
      .mockResolvedValueOnce({ data: null, error });

    const result = await readAllPages(readPage);

    expect(result.success).toBe(false);
  });
});
