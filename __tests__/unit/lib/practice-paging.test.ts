import { describe, expect, it, vi } from 'vitest';
import { loadAllPracticePages, parsePracticePreparePage } from '@/lib/practice-paging';

describe('loadAllPracticePages (#1865)', () => {
  it('loads pages one at a time in cursor order until hasMore is false', async () => {
    const cursors: Array<string | null> = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const pages = [
      { items: ['a', 'b'], nextCursor: 'cursor-1', hasMore: true },
      { items: ['c'], nextCursor: 'cursor-2', hasMore: true },
      { items: ['d'], nextCursor: 'cursor-3', hasMore: false },
    ];
    const fetchPage = vi.fn(async (cursor: string | null) => {
      cursors.push(cursor);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      const page = pages.shift();
      if (!page) throw new Error('unexpected extra page request');
      return page;
    });

    const items = await loadAllPracticePages(fetchPage);

    expect(items).toEqual(['a', 'b', 'c', 'd']);
    expect(cursors).toEqual([null, 'cursor-1', 'cursor-2']);
    expect(maxInFlight).toBe(1);
  });

  it('stops when hasMore is false even if nextCursor is set', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: ['a'], nextCursor: 'next', hasMore: false });

    await expect(loadAllPracticePages(fetchPage)).resolves.toEqual(['a']);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('stops when hasMore is true but nextCursor is null', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: ['a'], nextCursor: null, hasMore: true });

    await expect(loadAllPracticePages(fetchPage)).resolves.toEqual(['a']);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('propagates a page failure and stops requesting later pages', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ items: ['a'], nextCursor: 'cursor-1', hasMore: true })
      .mockRejectedValueOnce(new Error('page failed'));

    await expect(loadAllPracticePages(fetchPage)).rejects.toThrow('page failed');
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});

describe('parsePracticePreparePage (#1865)', () => {
  it('reads items, nextCursor and hasMore from the page envelope', () => {
    expect(
      parsePracticePreparePage({
        items: [{ id: 'fc-1' }],
        nextCursor: 'fc-1',
        hasMore: true,
      }),
    ).toEqual({ items: [{ id: 'fc-1' }], nextCursor: 'fc-1', hasMore: true });
  });

  it('falls back to an empty page for a malformed payload', () => {
    expect(parsePracticePreparePage(null)).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
    expect(parsePracticePreparePage({ items: 'nope', nextCursor: 1, hasMore: 'yes' })).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
  });
});
