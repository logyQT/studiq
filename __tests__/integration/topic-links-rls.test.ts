import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createAnonClient,
  createServiceClient,
  mockSignedInUser,
  seedGroupMembership,
  seedOrgMembership,
  signInClient,
} from '#test/integration/helpers';
import { createNextRequestWithParams, requiredAt } from '#test/integration/test-utils';
import { POST as copyCard } from '@/app/(backend)/api/v1/flashcards/[id]/copy/route';
import { PUT as updateCard } from '@/app/(backend)/api/v1/flashcards/[id]/route';
import { POST as batchCards } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { POST as importCards } from '@/app/(backend)/api/v1/flashcards/import/csv/route';
import { POST as createCard } from '@/app/(backend)/api/v1/flashcards/route';
import { PUT as updateQuestion } from '@/app/(backend)/api/v1/questions/[id]/route';
import { POST as importQuestions } from '@/app/(backend)/api/v1/questions/banks/[id]/import/route';
import { POST as createQuestion } from '@/app/(backend)/api/v1/questions/route';

/**
 * Topic links under the real RLS (#1541). Every write here runs with the session of a user:
 * `service_role` bypasses the policies, so it only seeds and reads the result.
 */

/** The only SQL surface, for a held lock. Never a database that is not local. */
const localDatabaseUrl = (() => {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) return null;
  const { hostname } = new URL(raw);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? raw : null;
})();

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createServiceClient();

let owner!: BeforeResult;
let stranger!: BeforeResult;
let colleague!: TestUserFixture;
let ownerClient!: SupabaseClient<Database>;
let colleagueClient!: SupabaseClient<Database>;
let orgId!: string;
let ownTopic!: string;
let secondTopic!: string;
let foreignTopic!: string;
let secondForeignTopic!: string;
let deckId!: string;
let bankId!: string;

/** One of the two link tables, its items and its replace function. */
interface Kind {
  name: 'flashcard' | 'question';
  lockedTable: 'flashcards' | 'questions';
  /** A new item of this user, in the organization of the owner or personal. */
  item(userId: string, organizationId: string | null): Promise<string>;
  insert(client: SupabaseClient<Database>, itemId: string, topicId: string): PromiseLike<Write>;
  retarget(
    client: SupabaseClient<Database>,
    itemId: string,
    from: string,
    to: { itemId: string } | { topicId: string },
  ): PromiseLike<Write>;
  remove(client: SupabaseClient<Database>, itemId: string, topicId: string): PromiseLike<Write>;
  replace(
    client: SupabaseClient<Database>,
    itemIds: string[],
    topicIds: string[],
  ): PromiseLike<Write>;
  /** The topics linked to the item, as `client` reads them. */
  topics(itemId: string, client?: SupabaseClient<Database>): Promise<string[]>;
}

type Write = { error: { code: string; message: string } | null };

function sorted(ids: string[]) {
  return ids.toSorted();
}

function topicIdsOf(result: { data: { topic_id: string }[] | null } & Write) {
  if (result.error) throw new Error(result.error.message);
  return sorted((result.data ?? []).map((row) => row.topic_id));
}

function idOf(result: { data: { id: string } | null } & Write) {
  if (!result.data) throw new Error(result.error?.message ?? 'no row');
  return result.data.id;
}

/** The deck or bank that holds the items of one owner: an item must have one. */
const containers = new Map<string, Promise<string>>();

function containerOf(
  table: 'flashcard_decks' | 'question_banks',
  userId: string,
  organizationId: string | null,
) {
  const key = `${table}:${userId}:${organizationId}`;
  let id = containers.get(key);
  if (!id) {
    id = Promise.resolve(
      service
        .from(table)
        .insert({
          name: `links-${suiteId}`,
          created_by: userId,
          organization_id: organizationId,
        })
        .select('id')
        .single(),
    ).then(idOf);
    containers.set(key, id);
  }
  return id;
}

const flashcards: Kind = {
  name: 'flashcard',
  lockedTable: 'flashcards',
  async item(userId, organizationId) {
    const deck = await containerOf('flashcard_decks', userId, organizationId);
    return idOf(
      await service
        .from('flashcards')
        .insert({
          front: `links-${suiteId}`,
          back: 'A',
          deck_id: deck,
          created_by: userId,
          organization_id: organizationId,
        })
        .select('id')
        .single(),
    );
  },
  insert: (client, itemId, topicId) =>
    client.from('flashcard_topic_assignments').insert({ flashcard_id: itemId, topic_id: topicId }),
  retarget: (client, itemId, from, to) =>
    client
      .from('flashcard_topic_assignments')
      .update('itemId' in to ? { flashcard_id: to.itemId } : { topic_id: to.topicId })
      .eq('flashcard_id', itemId)
      .eq('topic_id', from),
  remove: (client, itemId, topicId) =>
    client
      .from('flashcard_topic_assignments')
      .delete()
      .eq('flashcard_id', itemId)
      .eq('topic_id', topicId),
  replace: (client, itemIds, topicIds) =>
    client.rpc('replace_flashcard_topics', { p_flashcard_ids: itemIds, p_topic_ids: topicIds }),
  async topics(itemId, client = service) {
    return topicIdsOf(
      await client
        .from('flashcard_topic_assignments')
        .select('topic_id')
        .eq('flashcard_id', itemId),
    );
  },
};

const questions: Kind = {
  name: 'question',
  lockedTable: 'questions',
  async item(userId, organizationId) {
    const bank = await containerOf('question_banks', userId, organizationId);
    return idOf(
      await service
        .from('questions')
        .insert({
          type: 'open',
          content: `links-${suiteId}`,
          bank_id: bank,
          created_by: userId,
          organization_id: organizationId,
        })
        .select('id')
        .single(),
    );
  },
  insert: (client, itemId, topicId) =>
    client.from('question_topic_assignments').insert({ question_id: itemId, topic_id: topicId }),
  retarget: (client, itemId, from, to) =>
    client
      .from('question_topic_assignments')
      .update('itemId' in to ? { question_id: to.itemId } : { topic_id: to.topicId })
      .eq('question_id', itemId)
      .eq('topic_id', from),
  remove: (client, itemId, topicId) =>
    client
      .from('question_topic_assignments')
      .delete()
      .eq('question_id', itemId)
      .eq('topic_id', topicId),
  replace: (client, itemIds, topicIds) =>
    client.rpc('replace_question_topics', { p_question_ids: itemIds, p_topic_ids: topicIds }),
  async topics(itemId, client = service) {
    return topicIdsOf(
      await client.from('question_topic_assignments').select('topic_id').eq('question_id', itemId),
    );
  },
};

/** A link that no policy examines, as old data or shared content can carry one. */
async function seedLink(kind: Kind, itemId: string, topicId: string) {
  const { error } = await kind.insert(service, itemId, topicId);
  if (error) throw new Error(error.message);
}

async function topicOf(userId: string, organizationId: string | null, label: string) {
  return idOf(
    await service
      .from('topics')
      .insert({
        name: `links-${suiteId}-${label}`,
        created_by: userId,
        organization_id: organizationId,
      })
      .select('id')
      .single(),
  );
}

beforeAll(async () => {
  // Not the default name: other files delete every `seed-org-` organization while this one
  // runs, and its topics go with it.
  owner = await before({
    role: 'educator',
    org: `links-org-${suiteId}`,
    decks: 1,
    questions: 1,
  });
  orgId = owner.orgId ?? '';
  deckId = requiredAt(owner.created.decks, 0, 'seeded deck');
  const seeded = await service
    .from('questions')
    .select('bank_id')
    .eq('id', requiredAt(owner.created.questions, 0, 'seeded question'))
    .single();
  bankId = seeded.data?.bank_id ?? '';
  // Another educator with no organization in common: the owner sees none of their rows.
  stranger = await before({ role: 'educator' });

  colleague = await createTestUser({ role: 'educator' });
  const role = await service
    .from('org_roles')
    .select('id')
    .eq('organization_id', orgId)
    .eq('name', 'teacher')
    .single();
  await seedOrgMembership({
    organizationId: orgId,
    userId: colleague.id,
    orgRoleId: idOf(role),
  });

  ownTopic = await topicOf(owner.user.id, orgId, 'own');
  secondTopic = await topicOf(owner.user.id, orgId, 'second');
  foreignTopic = await topicOf(stranger.user.id, null, 'foreign');
  secondForeignTopic = await topicOf(stranger.user.id, null, 'foreign-second');
  ownerClient = await signInClient(owner.user);
  colleagueClient = await signInClient(colleague);
});

afterAll(async () => {
  for (const userId of [owner.user.id, colleague.id, stranger.user.id]) {
    for (const table of [
      'flashcards',
      'questions',
      'flashcard_decks',
      'question_banks',
      'topics',
    ] as const) {
      await service.from(table).delete().eq('created_by', userId);
    }
  }
  await cleanupOrganizationDeep(orgId);
});

describe.each([flashcards, questions])('$name topic links under RLS (#1541)', (kind) => {
  const mine = () => kind.item(owner.user.id, orgId);
  const theirs = () => kind.item(stranger.user.id, null);

  it('starts with a topic and an item that the owner cannot see', async () => {
    const hiddenItem = await theirs();

    const topics = await ownerClient.from('topics').select('id').eq('id', foreignTopic);
    const items = await ownerClient.from(kind.lockedTable).select('id').eq('id', hiddenItem);

    expect(topics.data).toEqual([]);
    expect(items.data).toEqual([]);
  });

  it('refuses a direct insert without a visible item and a visible topic', async () => {
    const item = await mine();
    const hiddenItem = await theirs();

    const hiddenTopic = await kind.insert(ownerClient, item, foreignTopic);
    const onHiddenItem = await kind.insert(ownerClient, hiddenItem, ownTopic);

    expect(hiddenTopic.error?.code).toBe('42501');
    expect(onHiddenItem.error?.code).toBe('42501');
    expect(await kind.topics(item)).toEqual([]);
    expect(await kind.topics(hiddenItem)).toEqual([]);
  });

  it('accepts a direct insert and delete on a visible item and topic', async () => {
    const item = await mine();

    expect((await kind.insert(ownerClient, item, ownTopic)).error).toBeNull();
    expect(await kind.topics(item)).toEqual([ownTopic]);
    expect((await kind.remove(ownerClient, item, ownTopic)).error).toBeNull();
    expect(await kind.topics(item)).toEqual([]);
  });

  it('refuses a direct update to a topic or an item that the caller cannot see', async () => {
    const item = await mine();
    const hiddenItem = await theirs();
    await seedLink(kind, item, ownTopic);

    const toTopic = await kind.retarget(ownerClient, item, ownTopic, { topicId: foreignTopic });
    const toItem = await kind.retarget(ownerClient, item, ownTopic, { itemId: hiddenItem });

    expect(toTopic.error?.code).toBe('42501');
    expect(toItem.error?.code).toBe('42501');
    expect(await kind.topics(item)).toEqual([ownTopic]);
    expect(await kind.topics(hiddenItem)).toEqual([]);
  });

  // RLS filters these rows without an error, so the stored links are the proof.
  it('changes no link of an item that the caller cannot see, also with a visible topic', async () => {
    const hiddenItem = await theirs();
    const item = await mine();
    await seedLink(kind, hiddenItem, ownTopic);

    await kind.retarget(ownerClient, hiddenItem, ownTopic, { topicId: secondTopic });
    await kind.retarget(ownerClient, hiddenItem, ownTopic, { itemId: item });
    await kind.remove(ownerClient, hiddenItem, ownTopic);

    expect(await kind.topics(hiddenItem)).toEqual([ownTopic]);
    expect(await kind.topics(item)).toEqual([]);
  });

  it('lets another member of the organization read the links', async () => {
    const item = await mine();
    await seedLink(kind, item, ownTopic);

    expect(await kind.topics(item, colleagueClient)).toEqual([ownTopic]);
  });

  it('keeps a topic that the editor cannot see, and removes it on request', async () => {
    const item = await mine();
    await seedLink(kind, item, foreignTopic);

    expect((await kind.replace(ownerClient, [item], [foreignTopic, ownTopic])).error).toBeNull();
    expect(await kind.topics(item)).toEqual(sorted([foreignTopic, ownTopic]));

    expect((await kind.replace(ownerClient, [item], [ownTopic])).error).toBeNull();
    expect(await kind.topics(item)).toEqual([ownTopic]);
  });

  // The removal of `ownTopic` runs first, so the unchanged links prove one transaction.
  it('keeps every old link when a new topic is refused', async () => {
    const item = await mine();
    await seedLink(kind, item, ownTopic);
    await seedLink(kind, item, foreignTopic);

    const { error } = await kind.replace(ownerClient, [item], [foreignTopic, secondForeignTopic]);

    expect(error?.code).toBe('42501');
    expect(await kind.topics(item)).toEqual(sorted([ownTopic, foreignTopic]));
  });

  it('replaces the links of several items, also with a repeated id', async () => {
    const first = await mine();
    const second = await mine();
    await seedLink(kind, first, secondTopic);

    const { error } = await kind.replace(ownerClient, [first, second, first], [ownTopic, ownTopic]);

    expect(error).toBeNull();
    expect(await kind.topics(first)).toEqual([ownTopic]);
    expect(await kind.topics(second)).toEqual([ownTopic]);
  });

  it('refuses an item that the caller cannot see, also with an empty list', async () => {
    const hiddenItem = await theirs();
    const item = await mine();
    await seedLink(kind, hiddenItem, ownTopic);
    await seedLink(kind, item, ownTopic);

    const alone = await kind.replace(ownerClient, [hiddenItem], []);
    const mixed = await kind.replace(ownerClient, [item, hiddenItem], []);

    expect(alone.error?.code).toBe('42501');
    expect(mixed.error?.code).toBe('42501');
    expect(await kind.topics(hiddenItem)).toEqual([ownTopic]);
    expect(await kind.topics(item)).toEqual([ownTopic]);
  });

  it.each([
    ['an anonymous client', createAnonClient],
    ['the service role', createServiceClient],
  ])('gives %s no right to execute the replacement', async (_label, makeClient) => {
    const item = await mine();
    await seedLink(kind, item, ownTopic);

    const { error } = await kind.replace(makeClient(), [item], []);

    expect(error?.message).toContain('permission denied for function');
    expect(await kind.topics(item)).toEqual([ownTopic]);
  });

  // Without the check, a `NULL` topic list removes no link and answers a success.
  it('refuses a null list', async () => {
    const item = await mine();
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the generated type forbids the value under test
    const missing = null as unknown as string[];

    expect((await kind.replace(ownerClient, [item], missing)).error?.code).toBe('22023');
    expect((await kind.replace(ownerClient, missing, [])).error?.code).toBe('22023');
  });

  // The foreign key check of a link insert does not conflict with this lock, so only the
  // lock of the function itself can make both calls wait.
  it.skipIf(!localDatabaseUrl)(
    'runs two replacements of one item one after the other',
    async () => {
      const item = await mine();
      const thirdTopic = await topicOf(owner.user.id, orgId, `${kind.name}-third`);
      const sql = postgres(localDatabaseUrl ?? '', { max: 2, onnotice: () => {} });
      let calls: Promise<Write[]> | undefined;
      try {
        await sql.begin(async (holder) => {
          await holder`select id from ${holder(`public.${kind.lockedTable}`)}
            where id = ${item} for no key update`;
          calls = Promise.all([
            kind.replace(ownerClient, [item], [secondTopic]),
            kind.replace(ownerClient, [item], [thirdTopic]),
          ]);

          await expect
            .poll(
              async () => {
                const [row] = await sql<{ waiting: number }[]>`
                  select count(*)::int as waiting from pg_stat_activity
                  where wait_event_type = 'Lock'
                    and query ilike ${`%replace_${kind.name}_topics%`}
                    and pid <> pg_backend_pid()`;
                return row?.waiting;
              },
              { timeout: 3000, interval: 100 },
            )
            .toBe(2);
        });

        expect((await calls)?.map((result) => result.error)).toEqual([null, null]);
        // Exactly one set: never both, and never none.
        expect([[secondTopic], [thirdTopic]]).toContainEqual(await kind.topics(item));
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
    15_000,
  );
});

describe('shared content and topic access (#1541)', () => {
  it('lets a reader of a topic read its flashcard links', async () => {
    const hiddenCard = await flashcards.item(stranger.user.id, null);
    await seedLink(flashcards, hiddenCard, ownTopic);

    expect(await flashcards.topics(hiddenCard, ownerClient)).toEqual([ownTopic]);
  });

  // A second SELECT policy shows the link of an answered question to the student. The row then
  // passes every read check, so only the write policies keep it unchanged.
  it('lets a student read, but not change, the link of an answered question they cannot see', async () => {
    const answered = await questions.item(stranger.user.id, null);
    await seedLink(questions, answered, ownTopic);
    const ownQuestion = await questions.item(owner.user.id, orgId);
    const attempt = idOf(
      await service
        .from('quiz_attempts')
        .insert({ user_id: owner.user.id, organization_id: orgId, total_questions: 1 })
        .select('id')
        .single(),
    );
    try {
      const answer = await service
        .from('student_answers')
        .insert({ attempt_id: attempt, question_id: answered, question_type: 'open' });
      if (answer.error) throw new Error(answer.error.message);
      expect(await questions.topics(answered, ownerClient)).toEqual([ownTopic]);

      await questions.retarget(ownerClient, answered, ownTopic, { topicId: secondTopic });
      await questions.retarget(ownerClient, answered, ownTopic, { itemId: ownQuestion });
      await questions.remove(ownerClient, answered, ownTopic);

      expect(await questions.topics(answered)).toEqual([ownTopic]);
      expect(await questions.topics(ownQuestion)).toEqual([]);
    } finally {
      await service.from('quiz_attempts').delete().eq('id', attempt);
    }
  });

  it('lets a member link their own card to a topic of the organization', async () => {
    const card = await flashcards.item(colleague.id, orgId);

    const { error } = await flashcards.replace(colleagueClient, [card], [ownTopic]);

    expect(error).toBeNull();
    expect(await flashcards.topics(card)).toEqual([ownTopic]);
  });

  // The database does not tie a share to the organization of the topic. A forced share from
  // another organization must open neither the policy nor the service check.
  it('does not accept a topic through a group share from another organization', async () => {
    const groupId = owner.defaultGroupId ?? '';
    await seedGroupMembership({ groupId, userId: owner.user.id, role: 'teacher' });
    const share = await service
      .from('topic_groups')
      .insert({ topic_id: secondForeignTopic, group_id: groupId });
    if (share.error) throw new Error(share.error.message);
    try {
      const card = await flashcards.item(owner.user.id, orgId);

      const direct = await flashcards.insert(ownerClient, card, secondForeignTopic);
      const api = await callApi(createCard, '/flashcards', {
        front: `links-${suiteId}-foreign-share`,
        back: 'A',
        deckId,
        topicIds: [secondForeignTopic],
      });

      expect(direct.error?.code).toBe('42501');
      expect(api.status).toBe(404);
    } finally {
      await service.from('topic_groups').delete().eq('topic_id', secondForeignTopic);
    }
  });
});

/** Calls a route as the owner, with their real session and organization. */
async function callApi<P extends Record<string, string>>(
  handler: (
    request: ReturnType<typeof createNextRequestWithParams>['request'],
    context: { params: Promise<P> },
  ) => Promise<Response>,
  path: string,
  body: unknown,
  params?: P,
  method = 'POST',
) {
  await mockSignedInUser(owner.user);
  const prepared = createNextRequestWithParams(
    `http://localhost/api/v1${path}`,
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a route without params ignores the context
    params ?? ({} as P),
    { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    { active_org_id: orgId },
  );
  return handler(prepared.request, { params: prepared.params });
}

async function expectOk(response: Response) {
  expect(response.ok, await response.clone().text()).toBe(true);
  return response;
}

async function cardByFront(front: string) {
  return idOf(await service.from('flashcards').select('id').eq('front', front).single());
}

/** The topics of every copy of the card with this front. */
async function copyTopics(label: string, sourceId: string) {
  const { data } = await service
    .from('flashcards')
    .select('id')
    .eq('front', `links-${suiteId}-${label}`)
    .neq('id', sourceId);
  return Promise.all((data ?? []).map((card) => flashcards.topics(card.id)));
}

async function newCard(label: string, topicIds: string[]) {
  const front = `links-${suiteId}-${label}`;
  await expectOk(await callApi(createCard, '/flashcards', { front, back: 'A', deckId, topicIds }));
  return cardByFront(front);
}

// `create` and `copy` ignore the error of the link insert, so a policy that refused one would
// still answer a success. Each path is therefore judged by the stored links.
describe('the application write paths with a real session (#1541)', () => {
  it('links the topics on create and update of a flashcard', async () => {
    const card = await newCard('create', [ownTopic]);
    expect(await flashcards.topics(card)).toEqual([ownTopic]);

    await expectOk(
      await callApi(
        updateCard,
        `/flashcards/${card}`,
        { front: `links-${suiteId}-create`, topicIds: [secondTopic] },
        { id: card },
        'PUT',
      ),
    );
    expect(await flashcards.topics(card)).toEqual([secondTopic]);
  });

  it('links the topics on batch create and on each batch topic operation', async () => {
    const front = `links-${suiteId}-batch`;
    await expectOk(
      await callApi(
        batchCards,
        '/flashcards/batch/create',
        { cards: [{ front, back: 'A' }], deckId, topicIds: [ownTopic] },
        { action: 'create' },
      ),
    );
    const card = await cardByFront(front);
    expect(await flashcards.topics(card)).toEqual([ownTopic]);

    for (const [operation, topicIds, expected] of [
      ['add', [secondTopic], [ownTopic, secondTopic]],
      ['remove', [ownTopic], [secondTopic]],
      ['set', [ownTopic], [ownTopic]],
    ] as const) {
      await expectOk(
        await callApi(
          batchCards,
          '/flashcards/batch/topics',
          { ids: [card], operation, topicIds },
          { action: 'topics' },
        ),
      );
      expect(await flashcards.topics(card), operation).toEqual(sorted([...expected]));
    }
  });

  it('copies one card with only the topics the caller can read', async () => {
    const source = await newCard('copy', [ownTopic]);
    await seedLink(flashcards, source, foreignTopic);

    await expectOk(
      await callApi(
        copyCard,
        `/flashcards/${source}/copy`,
        { targetDeckId: deckId },
        { id: source },
      ),
    );

    expect(await copyTopics('copy', source)).toEqual([[ownTopic]]);
  });

  it('copies a batch with only the topics the caller can read', async () => {
    const source = await newCard('batch-copy', [ownTopic]);
    await seedLink(flashcards, source, foreignTopic);

    await expectOk(
      await callApi(
        batchCards,
        '/flashcards/batch/copy',
        { ids: [source], targetDeckId: deckId },
        { action: 'copy' },
      ),
    );

    expect(await copyTopics('batch-copy', source)).toEqual([[ownTopic]]);
  });

  it('links the topic of a CSV flashcard import', async () => {
    const front = `links-${suiteId}-csv`;
    await expectOk(
      await callApi(importCards, '/flashcards/import/csv', {
        cards: [{ front, back: 'A', topic: `links-${suiteId}-own` }],
        deckId,
      }),
    );

    expect(await flashcards.topics(await cardByFront(front))).toEqual([ownTopic]);
  });

  it('links the topics on create and update of a question', async () => {
    const content = `links-${suiteId}-question`;
    const body = {
      bankId,
      type: 'mcq',
      content,
      explanation: fixtureExplanation(content),
      answers: [
        { content: 'A', isCorrect: true, orderIndex: 0 },
        { content: 'B', isCorrect: false, orderIndex: 1 },
      ],
      topicIds: [ownTopic],
    };
    await expectOk(await callApi(createQuestion, '/questions', body));
    const id = idOf(await service.from('questions').select('id').eq('content', content).single());
    expect(await questions.topics(id)).toEqual([ownTopic]);

    await expectOk(
      await callApi(
        updateQuestion,
        `/questions/${id}`,
        { content, topicIds: [secondTopic] },
        { id },
        'PUT',
      ),
    );
    expect(await questions.topics(id)).toEqual([secondTopic]);
  });

  it('links the topic of a question import', async () => {
    const content = `links-${suiteId}-import`;
    await expectOk(
      await callApi(
        importQuestions,
        `/questions/banks/${bankId}/import`,
        {
          questions: [
            {
              type: 'open',
              content,
              modelAnswer: 'Because the water evaporates and then condenses again.',
              answers: [],
              topics: [`links-${suiteId}-own`],
            },
          ],
        },
        { id: bankId },
      ),
    );
    const row = await service.from('questions').select('id').eq('content', content).single();

    expect(await questions.topics(idOf(row))).toEqual([ownTopic]);
  });

  it('answers JSON from a refused write', async () => {
    const response = await callApi(createCard, '/flashcards', {
      front: `links-${suiteId}-refused`,
      back: 'A',
      deckId,
      topicIds: [foreignTopic],
    });

    expect(response.status).toBe(404);
    expect(await json<{ success: boolean }>(response)).toMatchObject({ success: false });
  });
});
