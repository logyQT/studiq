export interface PracticePreparePage {
  items: unknown[];
  nextCursor: string | null;
  hasMore: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Reads one `practice/prepare` page payload, falling back to an empty page. */
export function parsePracticePreparePage(data: unknown): PracticePreparePage {
  if (!isRecord(data)) return { items: [], nextCursor: null, hasMore: false };
  const items = Array.isArray(data.items) ? data.items : [];
  const nextCursor = typeof data.nextCursor === 'string' ? data.nextCursor : null;
  const hasMore = data.hasMore === true;
  return { items, nextCursor, hasMore };
}

/**
 * Loads every page of a paged practice endpoint one at a time, following
 * `nextCursor` until the server reports no more cards.
 */
export async function loadAllPracticePages<T>(
  fetchPage: (cursor: string | null) => Promise<{
    items: T[];
    nextCursor: string | null;
    hasMore: boolean;
  }>,
): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await fetchPage(cursor);
    items.push(...page.items);
    if (!page.hasMore || page.nextCursor === null) return items;
    cursor = page.nextCursor;
  }
}
