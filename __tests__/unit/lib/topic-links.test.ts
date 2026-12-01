import { addTopicLinks, replaceTopicLinks } from '@studiq/server/lib/topic-links';
import { describe, expect, it } from 'vitest';
import { type LinkStep, linkTable } from '#test/helpers/topic-link-table';

const TABLE = 'flashcard_topic_assignments';
const links = (...pairs: string[]) => linkTable('flashcard_id', pairs);

describe('replaceTopicLinks (#1541)', () => {
  it('leaves the item with exactly the wanted topics', async () => {
    const store = links('fc-1:old', 'fc-1:kept', 'fc-other:old');

    const failed = await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['kept', 'new']);

    expect(failed).toBeNull();
    expect(store.pairs()).toEqual(['fc-1:kept', 'fc-1:new', 'fc-other:old']);
  });

  // A stricter write policy checks every proposed row, also one that conflicts, so a link that
  // the item already has must not be sent again.
  it('inserts only the missing pairs of each item', async () => {
    const store = links('fc-1:a', 'fc-2:b');

    await replaceTopicLinks(store.client, TABLE, ['fc-1', 'fc-2'], ['a', 'b']);

    expect(store.inserted()).toEqual(['fc-1:b', 'fc-2:a']);
    expect(store.pairs()).toEqual(['fc-1:a', 'fc-1:b', 'fc-2:a', 'fc-2:b']);
  });

  it('adds the new links before it removes the old ones', async () => {
    const store = links('fc-1:old');

    await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['new']);

    expect(store.steps()).toEqual(['read', 'insert', 'delete']);
  });

  it('sends no insert when no pair is missing', async () => {
    const store = links('fc-1:a', 'fc-1:b');

    await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['a']);

    expect(store.steps()).toEqual(['read', 'delete']);
    expect(store.pairs()).toEqual(['fc-1:a']);
  });

  it('removes every link of the items for an empty list, without a read or an insert', async () => {
    const store = links('fc-1:a', 'fc-1:b', 'fc-other:a');

    await replaceTopicLinks(store.client, TABLE, ['fc-1'], []);

    expect(store.steps()).toEqual(['delete']);
    expect(store.pairs()).toEqual(['fc-other:a']);
  });

  it.each<[LinkStep, LinkStep[]]>([
    ['read', ['read']],
    ['insert', ['read', 'insert']],
  ])('writes no change when the %s fails', async (step, steps) => {
    const store = links('fc-1:old');
    store.fail(step);

    const failed = await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['new']);

    expect(failed).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(store.steps()).toEqual(steps);
    expect(store.pairs()).toEqual(['fc-1:old']);
  });

  it('reports a failed delete, and keeps the old links beside the new ones', async () => {
    const store = links('fc-1:old');
    store.fail('delete');

    const failed = await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['new']);

    expect(failed).toEqual({ success: false, error: 'INTERNAL_SERVER' });
    expect(store.pairs()).toEqual(['fc-1:new', 'fc-1:old']);
  });

  it('keeps the mapped code of a refused write', async () => {
    const store = links();
    store.fail('insert', '42501');

    const failed = await replaceTopicLinks(store.client, TABLE, ['fc-1'], ['a']);

    expect(failed).toEqual({ success: false, error: 'FORBIDDEN' });
  });

  it('reads every page of the existing links', async () => {
    // More links than one page and than the API row limit of 1000.
    const ids = Array.from({ length: 1201 }, (_, i) => `fc-${String(i).padStart(4, '0')}`);
    const store = linkTable(
      'flashcard_id',
      ids.map((id) => `${id}:a`),
    );

    await replaceTopicLinks(store.client, TABLE, ids, ['a']);

    expect(store.inserted()).toEqual([]);
  });

  it('sends a repeated item or topic once', async () => {
    const store = links();

    await replaceTopicLinks(store.client, TABLE, ['fc-1', 'fc-1'], ['a', 'a']);

    expect(store.inserted()).toEqual(['fc-1:a']);
  });

  it('writes the question table with its own item column', async () => {
    const store = linkTable('question_id', ['q-1:old']);

    await replaceTopicLinks(store.client, 'question_topic_assignments', ['q-1'], ['new']);

    expect(store.pairs()).toEqual(['q-1:new']);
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
});
