import { addTopicLinks, replaceTopicLinks } from '@studiq/server/lib/topic-links';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { type LinkStep, linkTable } from '#test/helpers/topic-link-table';

const TABLE = 'flashcard_topic_assignments';
const links = (...pairs: string[]) => linkTable('flashcard_id', pairs);

function rpcClient(error: { code: string; message: string } | null) {
  const rpc = vi.fn().mockResolvedValue({ data: null, error });
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- partial SupabaseClient test double
  return { client: { rpc } as unknown as SupabaseClient<Database>, rpc };
}

describe('replaceTopicLinks (#1541)', () => {
  it.each([
    ['flashcard_topic_assignments', 'replace_flashcard_topics', 'p_flashcard_ids'],
    ['question_topic_assignments', 'replace_question_topics', 'p_question_ids'],
  ] as const)('sends one %s replacement to %s', async (table, name, itemArg) => {
    const { client, rpc } = rpcClient(null);

    const failed = await replaceTopicLinks(client, table, ['i-1', 'i-2', 'i-1'], ['a', 'a']);

    expect(failed).toBeNull();
    // One call is one transaction. A query of its own would run outside it.
    expect(rpc.mock.calls).toEqual([[name, { [itemArg]: ['i-1', 'i-2'], p_topic_ids: ['a'] }]]);
  });

  it('sends an empty topic list, which removes every link of the items', async () => {
    const { client, rpc } = rpcClient(null);

    await replaceTopicLinks(client, TABLE, ['fc-1'], []);

    expect(rpc.mock.calls).toEqual([
      ['replace_flashcard_topics', { p_flashcard_ids: ['fc-1'], p_topic_ids: [] }],
    ]);
  });

  it('sends no call without an item', async () => {
    const { client, rpc } = rpcClient(null);

    const failed = await replaceTopicLinks(client, TABLE, [], ['a']);

    expect(failed).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['XX000', 'INTERNAL_SERVER'],
    ['42501', 'FORBIDDEN'],
  ])('maps the database error %s to %s', async (code, error) => {
    const { client } = rpcClient({ code, message: 'refused' });

    const failed = await replaceTopicLinks(client, TABLE, ['fc-1'], ['a']);

    expect(failed).toEqual({ success: false, error });
  });
});

describe('addTopicLinks (#1541)', () => {
  it('adds the missing links and removes none', async () => {
    const store = links('fc-1:old', 'fc-1:a');

    const failed = await addTopicLinks(store.client, TABLE, ['fc-1'], ['a', 'b']);

    expect(failed).toBeNull();
    expect(store.pairs()).toEqual(['fc-1:a', 'fc-1:b', 'fc-1:old']);
    expect(store.steps()).toEqual(['read', 'insert']);
  });

  it('sends no query for an empty list', async () => {
    const store = links('fc-1:a');

    await addTopicLinks(store.client, TABLE, ['fc-1'], []);

    expect(store.steps()).toEqual([]);
  });

  // The write policy checks every proposed row, also one that conflicts, so a link that the
  // item already has must not be sent again.
  it('inserts only the missing pairs of each item', async () => {
    const store = links('fc-1:a', 'fc-2:b');

    await addTopicLinks(store.client, TABLE, ['fc-1', 'fc-2'], ['a', 'b']);

    expect(store.inserted()).toEqual(['fc-1:b', 'fc-2:a']);
    expect(store.pairs()).toEqual(['fc-1:a', 'fc-1:b', 'fc-2:a', 'fc-2:b']);
  });

  it.each<[LinkStep, LinkStep[]]>([
    ['read', ['read']],
    ['insert', ['read', 'insert']],
  ])('writes no change when the %s fails', async (step, steps) => {
    const store = links('fc-1:old');
    store.fail(step);

    const failed = await addTopicLinks(store.client, TABLE, ['fc-1'], ['new']);

    expect(failed).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(store.steps()).toEqual(steps);
    expect(store.pairs()).toEqual(['fc-1:old']);
  });

  it('reads every page of the existing links', async () => {
    // More links than one page and than the API row limit of 1000.
    const ids = Array.from({ length: 1201 }, (_, i) => `fc-${String(i).padStart(4, '0')}`);
    const store = linkTable(
      'flashcard_id',
      ids.map((id) => `${id}:a`),
    );

    await addTopicLinks(store.client, TABLE, ids, ['a']);

    expect(store.inserted()).toEqual([]);
  });

  it('sends a repeated item or topic once', async () => {
    const store = links();

    await addTopicLinks(store.client, TABLE, ['fc-1', 'fc-1'], ['a', 'a']);

    expect(store.inserted()).toEqual(['fc-1:a']);
  });
});
