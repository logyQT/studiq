import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canPage } from '@/hooks/use-cursor-pagination';

/**
 * A filter change keeps the previous page set on screen (`keepPreviousData`)
 * until the new first page arrives. Those rows carry the previous key's cursor,
 * so paging from them would append another filter's page under the new key.
 * The hook is wired into client screens and this suite has no component
 * harness, so the truth table covers the predicate and one source-level
 * assertion covers the wiring, the style `org-scoped-list-gate.test.ts` uses.
 */
describe('canPage', () => {
  it('pages while the rows belong to the current key and the server reported more', () => {
    expect(canPage(false, true)).toBe(true);
  });

  it('stops at the end of the current key', () => {
    expect(canPage(false, false)).toBe(false);
  });

  it('does not page from the rows of the previous filter', () => {
    expect(canPage(true, true)).toBe(false);
  });

  it('does not page from a placeholder with no next page', () => {
    expect(canPage(true, false)).toBe(false);
  });
});

describe('useCursorPagination', () => {
  it('reports hasNextPage through the placeholder guard', () => {
    const source = readFileSync('apps/web/src/hooks/use-cursor-pagination.ts', 'utf8');

    expect(source).toContain('hasNextPage: canPage(result.isPlaceholderData, result.hasNextPage),');
  });
});
