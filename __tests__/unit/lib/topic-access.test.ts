import { AccountType, type RequestContext } from '@studiq/authz';
import { success } from '@studiq/server/lib/service-result';
import { assertTopicsLinkable, readableTopicIds } from '@studiq/server/lib/topic-access';
import { describe, expect, it, vi } from 'vitest';
import { asSupabaseClient } from '#test/helpers/supabase-double';

// #1333, the 431 finding: a copy reads the union of the topic ids of its sources, and a large
// union must not travel in one `id=in.(…)` — the gateway refuses a long request line.

vi.mock('@studiq/server/lib/authz', () => ({
  accessibleFilter: vi.fn().mockResolvedValue({}),
  Permission: { TOPIC_READ: 'topic.read' as const },
}));

const ctx: RequestContext = {
  userId: 'me',
  accountType: AccountType.EDUCATOR,
  traceId: 't',
  url: '',
  method: 'POST',
  activeOrgId: 'org-1',
  orgRoleId: 'role',
  groupIds: [],
  permissionScopes: {},
};

/** A `topics` chain: every call returns the chain, awaiting it answers `rows`. */
function topicTable(rows: readonly string[]) {
  const chunks: string[][] = [];
  const query: Record<string, ReturnType<typeof vi.fn>> & { then: unknown } = {
    select: vi.fn(() => query),
    in: vi.fn((_column: string, chunk: string[]) => {
      chunks.push(chunk);
      return query;
    }),
    eq: vi.fn(() => query),
    is: vi.fn(() => query),
    or: vi.fn(() => query),
    then: (resolve: (value: unknown) => unknown) =>
      resolve({ data: rows.map((id) => ({ id })), error: null }),
  };
  return { query, chunks };
}

const ids = (count: number) => Array.from({ length: count }, (_, index) => `t-${index}`);

const links = (pairs: ReadonlyArray<[string, string]>) =>
  pairs.map(([itemId, topicId]) => ({ itemId, topicId }));

describe('readableTopicIds', () => {
  it('sends a long id list in bounded chunks, not one filter', async () => {
    const topics = topicTable([]);

    await readableTopicIds(asSupabaseClient({ from: () => topics.query }), ids(250), ctx);

    expect(topics.chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50]);
  });

  it('answers the ids that the read scope returned, across every chunk', async () => {
    const topics = topicTable(['t-5', 't-199']);

    const readable = await readableTopicIds(
      asSupabaseClient({ from: () => topics.query }),
      ids(250),
      ctx,
    );

    expect(readable).toEqual({ success: true, data: new Set(['t-5', 't-199']) });
  });

  it('reads nothing without an id', async () => {
    const topics = topicTable([]);

    const readable = await readableTopicIds(
      asSupabaseClient({ from: () => topics.query }),
      [],
      ctx,
    );

    expect(readable).toEqual({ success: true, data: new Set() });
    expect(topics.query.select).not.toHaveBeenCalled();
  });
});

describe('assertTopicsLinkable', () => {
  it('passes a topic that the caller can read', async () => {
    const topics = topicTable(['t-1']);

    const refused = await assertTopicsLinkable(
      asSupabaseClient({ from: () => topics.query }),
      ['t-1'],
      ctx,
    );

    expect(refused).toBeNull();
  });

  it('refuses the call when a topic is not readable and nothing carries it', async () => {
    const topics = topicTable(['t-1']);

    const refused = await assertTopicsLinkable(
      asSupabaseClient({ from: () => topics.query }),
      ['t-1', 't-hidden'],
      ctx,
    );

    expect(refused).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });

  it('passes an unreadable topic that every item already carries', async () => {
    const topics = topicTable(['t-1']);

    const refused = await assertTopicsLinkable(
      asSupabaseClient({ from: () => topics.query }),
      ['t-1', 't-hidden'],
      ctx,
      {
        itemIds: ['i-1', 'i-2'],
        readLinks: () =>
          Promise.resolve(
            success(
              links([
                ['i-1', 't-hidden'],
                ['i-2', 't-hidden'],
              ]),
            ),
          ),
      },
    );

    expect(refused).toBeNull();
  });

  it('refuses an unreadable topic that only some of the items carry', async () => {
    const topics = topicTable(['t-1']);

    const refused = await assertTopicsLinkable(
      asSupabaseClient({ from: () => topics.query }),
      ['t-1', 't-hidden'],
      ctx,
      {
        itemIds: ['i-1', 'i-2'],
        readLinks: () => Promise.resolve(success(links([['i-1', 't-hidden']]))),
      },
    );

    expect(refused).toMatchObject({ success: false, error: 'NOT_FOUND' });
  });
});
