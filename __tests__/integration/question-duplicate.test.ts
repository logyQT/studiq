import { z } from '@studiq/server/lib/zod';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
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
  seedOrgMembership,
  signInClient,
} from '#test/integration/helpers';
import { createNextRequestWithParams, requiredAt } from '#test/integration/test-utils';
import { POST as duplicate } from '@/app/(backend)/api/v1/questions/[id]/duplicate/route';

/**
 * A copy of one item in the same bank (#1357), with the real session of a user: the function
 * that writes the copy runs with the rights of the caller, as in the app.
 */

/** The only SQL surface, for a trigger that fails one insert. Never a database that is not local. */
const localDatabaseUrl = (() => {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) return null;
  const { hostname } = new URL(raw);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? raw : null;
})();

const suiteId = crypto.randomUUID().slice(0, 8);
const service = createServiceClient();

interface Copy {
  id: string;
  type: string;
  content: string;
  created_by: string;
  bank_id: string;
  organization_id: string | null;
  topics: Array<{ id: string; name: string }>;
  explanation: string | null;
  model_answer?: string | null;
  question_answers: Array<{ content: string; is_correct: boolean; order_index: number }>;
}

let author!: BeforeResult;
let outsider!: BeforeResult;
let colleague!: TestUserFixture;
let admin!: TestUserFixture;
let member!: TestUserFixture;
let orgId!: string;
let bankId!: string;
let questionId!: string;
let topicId!: string;
let authorClient!: SupabaseClient<Database>;

function idOf(result: { data: { id: string } | null; error: { message: string } | null }) {
  if (!result.data) throw new Error(result.error?.message ?? 'no row');
  return result.data.id;
}

async function roleId(organizationId: string, name: string) {
  return idOf(
    await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('name', name)
      .single(),
  );
}

async function join(user: TestUserFixture, role: string) {
  await seedOrgMembership({
    organizationId: orgId,
    userId: user.id,
    orgRoleId: await roleId(orgId, role),
  });
}

/** Calls the route as `user`, with their real session and the organisation of the test. */
async function copyAs(
  user: { email: string; password?: string },
  id: string,
  body?: unknown,
  organizationId = orgId,
) {
  await mockSignedInUser(user);
  const { request, params } = createNextRequestWithParams(
    `http://localhost/api/v1/questions/${id}/duplicate`,
    { id },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { active_org_id: organizationId },
  );
  const response = await duplicate(request, { params });
  return { status: response.status, body: await json<{ data?: Copy }>(response) };
}

async function questionsInBank() {
  const { data, error } = await service
    .from('questions')
    .select('id')
    .eq('bank_id', bankId)
    .neq('status', 'deleted');
  if (error) throw new Error(error.message);
  return data.map((row) => row.id).toSorted();
}

async function optionsOf(id: string) {
  const { data, error } = await service
    .from('question_options')
    .select('content, is_correct, order_index, match_group, match_side')
    .eq('question_id', id)
    .order('order_index');
  if (error) throw new Error(error.message);
  return data;
}

async function stored(id: string) {
  const { data, error } = await service
    .from('questions')
    .select(
      'type, content, explanation, model_answer, version, created_by, visibility, status, organization_id',
    )
    .eq('id', id)
    .single();
  if (error) throw new Error(error.message);
  return data;
}

/** An item that only the service role can place: another type, a text of the longest length. */
async function plant(row: Partial<Database['public']['Tables']['questions']['Insert']>) {
  return idOf(
    await service
      .from('questions')
      .insert({
        type: 'open',
        content: `dup-${suiteId}-planted`,
        created_by: author.user.id,
        organization_id: orgId,
        bank_id: bankId,
        visibility: 'group',
        ...row,
      })
      .select('id')
      .single(),
  );
}

beforeAll(async () => {
  // Not the default name: other files delete every `seed-org-` organization while they run.
  author = await before({
    role: 'educator',
    org: `dup-org-${suiteId}`,
    topics: 1,
    questions: 1,
  });
  orgId = author.orgId ?? '';
  questionId = requiredAt(author.created.questions, 0, 'seeded question');
  topicId = requiredAt(author.created.topics, 0, 'seeded topic');
  const seeded = await service.from('questions').select('bank_id').eq('id', questionId).single();
  bankId = seeded.data?.bank_id ?? '';
  authorClient = await signInClient(author.user);

  const link = await service
    .from('question_topic_assignments')
    .insert({ question_id: questionId, topic_id: topicId });
  if (link.error) throw new Error(link.error.message);

  colleague = await createTestUser({ role: 'educator' });
  admin = await createTestUser({ role: 'manager' });
  member = await createTestUser({ role: 'student' });
  await join(colleague, 'teacher');
  await join(admin, 'admin');
  await join(member, 'member');

  outsider = await before({ role: 'educator', org: `dup-other-${suiteId}` });
});

beforeEach(async () => {
  // Every test starts from the one seeded item and the planted ones it makes itself.
  const { data } = await service
    .from('questions')
    .select('id')
    .eq('bank_id', bankId)
    .neq('id', questionId);
  const extra = (data ?? []).map((row) => row.id);
  if (extra.length > 0) {
    await service.from('quiz_questions').delete().in('question_id', extra);
    await service.from('questions').delete().in('id', extra);
  }
});

afterAll(async () => {
  for (const userId of [author.user.id, admin.id, colleague.id, outsider.user.id]) {
    const { data } = await service.from('questions').select('id').eq('created_by', userId);
    const ids = (data ?? []).map((row) => row.id);
    if (ids.length > 0) {
      await service.from('exposure_events').delete().in('question_id', ids);
      await service.from('quiz_questions').delete().in('question_id', ids);
      await service.from('questions').delete().in('id', ids);
    }
    await service.from('topics').delete().eq('created_by', userId);
  }
  await cleanupOrganizationDeep(orgId);
  await cleanupOrganizationDeep(outsider.orgId ?? '');
});

describe('POST /api/v1/questions/:id/duplicate (#1357)', () => {
  it('copies the item with its key, options and topics, in the same bank', async () => {
    const original = await stored(questionId);
    const originalOptions = await optionsOf(questionId);

    const { status, body } = await copyAs(author.user, questionId);

    expect(status).toBe(201);
    const copy = body.data;
    if (!copy) throw new Error('no copy in the answer');
    expect(copy.id).not.toBe(questionId);
    expect(copy.bank_id).toBe(bankId);
    expect(copy.created_by).toBe(author.user.id);
    expect(copy.type).toBe(original.type);
    expect(copy.content).toBe(`(copy) ${original.content}`);
    expect(copy.explanation).toBe(original.explanation);
    expect(copy.topics.map((topic) => topic.id)).toEqual([topicId]);
    expect(
      copy.question_answers
        .map(({ content, is_correct, order_index }) => ({ content, is_correct, order_index }))
        .toSorted((a, b) => a.order_index - b.order_index),
    ).toEqual(
      originalOptions.map(({ content, is_correct, order_index }) => ({
        content,
        is_correct,
        order_index,
      })),
    );
    expect(originalOptions.filter((option) => option.is_correct)).toHaveLength(1);
    expect(await questionsInBank()).toEqual([questionId, copy.id].toSorted());
  });

  it('stores the copy as a new open item that the usual options inserts version', async () => {
    const { body } = await copyAs(author.user, questionId);
    const row = await stored(body.data?.id ?? '');
    const original = await stored(questionId);

    expect(row).toMatchObject({
      status: 'open',
      visibility: original.visibility,
      // The copy stays in the organisation of the bank, so its members read it as they read the original.
      organization_id: original.organization_id,
      created_by: author.user.id,
      // Each option insert moves the version, exactly as for an item made by `create`.
      version: 1 + (await optionsOf(body.data?.id ?? '')).length,
    });
  });

  it('leaves the original as it was', async () => {
    const original = await stored(questionId);
    const options = await optionsOf(questionId);

    await copyAs(author.user, questionId);

    expect(await stored(questionId)).toEqual(original);
    expect(await optionsOf(questionId)).toEqual(options);
  });

  it('starts the copy with an empty ledger and no assessment binding', async () => {
    // The quiz is placed directly: creating one through the API needs a plan entitlement.
    const quizId = idOf(
      await service
        .from('quizzes')
        .insert({ name: `dup-${suiteId}-quiz`, created_by: author.user.id, organization_id: orgId })
        .select('id')
        .single(),
    );
    const bound = await service
      .from('quiz_questions')
      .insert({ quiz_id: quizId, question_id: questionId, order_index: 0 });
    if (bound.error) throw new Error(bound.error.message);
    const seen = await service.from('exposure_events').insert({
      student_id: colleague.id,
      question_id: questionId,
      organization_id: orgId,
      group_ids: [],
    });
    if (seen.error) throw new Error(seen.error.message);

    const { body } = await copyAs(author.user, questionId);
    const copyId = body.data?.id ?? '';

    const events = await service
      .from('exposure_events')
      .select('id', { count: 'exact', head: true })
      .eq('question_id', copyId);
    const bindings = await service
      .from('quiz_questions')
      .select('quiz_id', { count: 'exact', head: true })
      .eq('question_id', copyId);
    expect(events.count).toBe(0);
    expect(bindings.count).toBe(0);
    await service.from('exposure_events').delete().eq('question_id', questionId);
    await service.from('quiz_questions').delete().eq('quiz_id', quizId);
    await service.from('quizzes').delete().eq('id', quizId);
  });

  it('copies the model answer of an open item', async () => {
    const open = await plant({
      content: `dup-${suiteId}-open`,
      model_answer: 'The water evaporates, then condenses and falls again.',
    });

    const { status, body } = await copyAs(author.user, open);

    expect(status).toBe(201);
    expect(await stored(body.data?.id ?? '')).toMatchObject({
      type: 'open',
      model_answer: 'The water evaporates, then condenses and falls again.',
    });
    expect(await optionsOf(body.data?.id ?? '')).toEqual([]);
  });

  it('keeps the match columns of the options', async () => {
    const matching = await plant({ type: 'matching', content: `dup-${suiteId}-matching` });
    const group = crypto.randomUUID();
    const options = await service.from('question_options').insert([
      {
        question_id: matching,
        content: 'Warsaw',
        order_index: 0,
        match_group: group,
        match_side: 'left',
      },
      {
        question_id: matching,
        content: 'Poland',
        order_index: 1,
        match_group: group,
        match_side: 'right',
      },
    ]);
    if (options.error) throw new Error(options.error.message);

    const { status, body } = await copyAs(author.user, matching);

    expect(status).toBe(201);
    expect(await optionsOf(body.data?.id ?? '')).toEqual([
      {
        content: 'Warsaw',
        is_correct: false,
        order_index: 0,
        match_group: group,
        match_side: 'left',
      },
      {
        content: 'Poland',
        is_correct: false,
        order_index: 1,
        match_group: group,
        match_side: 'right',
      },
    ]);
  });

  it('uses the label of the request', async () => {
    const { body } = await copyAs(author.user, questionId, { label: '(kopia)' });

    expect(body.data?.content.startsWith('(kopia) ')).toBe(true);
  });

  it('cuts the end of the longest text, so the copy is stored', async () => {
    const long = await plant({ content: 'q'.repeat(255) });

    const { status, body } = await copyAs(author.user, long);

    expect(status).toBe(201);
    expect(body.data?.content).toHaveLength(255);
    expect(body.data?.content.startsWith('(copy) q')).toBe(true);
  });

  it('copies only the topics the caller can read', async () => {
    const foreign = idOf(
      await service
        .from('topics')
        .insert({
          name: `dup-${suiteId}-foreign`,
          created_by: outsider.user.id,
          organization_id: null,
        })
        .select('id')
        .single(),
    );
    const link = await service
      .from('question_topic_assignments')
      .insert({ question_id: questionId, topic_id: foreign });
    if (link.error) throw new Error(link.error.message);

    const { status, body } = await copyAs(author.user, questionId);

    expect(status).toBe(201);
    expect(body.data?.topics.map((topic) => topic.id)).toEqual([topicId]);
    await service.from('question_topic_assignments').delete().eq('topic_id', foreign);
    await service.from('topics').delete().eq('id', foreign);
  });

  it('lets staff whose scope reaches the key copy the item, and the copy is theirs', async () => {
    const { status, body } = await copyAs(admin, questionId);

    expect(status).toBe(201);
    expect(body.data?.created_by).toBe(admin.id);
    expect(body.data?.bank_id).toBe(bankId);
  });

  it('refuses a colleague who does not hold the key, and writes nothing', async () => {
    const { status } = await copyAs(colleague, questionId);

    expect(status).toBe(403);
    expect(await questionsInBank()).toEqual([questionId]);
  });

  it('refuses a member who cannot create questions', async () => {
    const { status } = await copyAs(member, questionId);

    expect(status).toBe(403);
    expect(await questionsInBank()).toEqual([questionId]);
  });

  it('answers 404 for an item of another organisation, and writes nothing', async () => {
    const { status } = await copyAs(outsider.user, questionId, undefined, outsider.orgId ?? '');

    expect(status).toBe(404);
    expect(await questionsInBank()).toEqual([questionId]);
  });

  it('answers 404 for a personal item while an organisation is active, and writes nothing', async () => {
    const personal = await plant({ organization_id: null });
    const inBank = await questionsInBank();

    const { status } = await copyAs(author.user, personal);

    expect(status).toBe(404);
    expect(await questionsInBank()).toEqual(inBank);
  });

  it('answers 404 for an item that does not exist, and 404 for a deleted one', async () => {
    const gone = await plant({ content: `dup-${suiteId}-gone`, status: 'deleted' });

    expect((await copyAs(author.user, crypto.randomUUID())).status).toBe(404);
    expect((await copyAs(author.user, gone)).status).toBe(404);
  });

  it('answers 422 for a label that is too long, and writes nothing', async () => {
    const { status } = await copyAs(author.user, questionId, { label: 'x'.repeat(33) });

    expect(status).toBe(422);
    expect(await questionsInBank()).toEqual([questionId]);
  });

  it('answers 429 when the copy would pass the limit of questions, and writes nothing', async () => {
    // The plan of the organisation allows 50 questions per member: one is seeded, so 49 more fill it.
    const filler = Array.from({ length: 49 }, (_, index) => ({
      type: 'open' as const,
      content: `dup-${suiteId}-filler-${index}`,
      created_by: author.user.id,
      organization_id: orgId,
      bank_id: bankId,
      visibility: 'group' as const,
    }));
    const filled = await service.from('questions').insert(filler);
    if (filled.error) throw new Error(filled.error.message);
    const countBefore = (await questionsInBank()).length;

    const { status } = await copyAs(author.user, questionId);

    expect(status).toBe(429);
    expect(await questionsInBank()).toHaveLength(countBefore);
  });

  // A trigger fails the insert of the copied options. One transaction means the question insert
  // that came first is rolled back too, and no copy stays in the bank.
  it.skipIf(!localDatabaseUrl)(
    'leaves no copy behind when one write of the function fails',
    async () => {
      const marked = await plant({ content: `dup-${suiteId}-marked` });
      const options = await service.from('question_options').insert([
        { question_id: marked, content: 'fine', order_index: 0, is_correct: true },
        { question_id: marked, content: `boom-${suiteId}`, order_index: 1, is_correct: false },
      ]);
      if (options.error) throw new Error(options.error.message);
      const inBank = await questionsInBank();
      const sql = postgres(localDatabaseUrl ?? '', { max: 1, onnotice: () => {} });
      const name = `test_fail_copy_option_${suiteId}`;
      try {
        await sql.unsafe(`
          create function public.${name}() returns trigger language plpgsql as $fn$
          begin
            if new.content = 'boom-${suiteId}' and new.question_id <> '${marked}'::uuid then
              raise exception 'injected option insert failure';
            end if;
            return new;
          end;
          $fn$;
        `);
        await sql.unsafe(`
          create trigger ${name} before insert on public.question_options
          for each row execute function public.${name}()
        `);

        const { status } = await copyAs(author.user, marked);

        expect(status).toBe(500);
        expect(await questionsInBank()).toEqual(inBank);
      } finally {
        await sql.unsafe(`drop trigger if exists ${name} on public.question_options`);
        await sql.unsafe(`drop function if exists public.${name}()`);
        await sql.end({ timeout: 5 });
      }
    },
  );
});

const directPayload = () => ({
  p_question: {
    type: 'open',
    content: `dup-${suiteId}-direct`,
    explanation: null,
    model_answer: 'An answer.',
    organization_id: orgId,
    visibility: 'group',
    bank_id: bankId,
  },
  p_options: [],
  p_topic_ids: [],
});

/** One item of `create_questions_with_options`: the question of `directPayload`, no options, no topics. */
const batchItem = () => ({
  question: directPayload().p_question,
  options: [],
  topic_ids: [],
});

describe('create_question_with_options (#1357)', () => {
  it.each(['create_question_with_options', 'create_questions_with_options'])(
    'keeps %s an invoker with an empty search_path, open to signed-in users only',
    async (name) => {
      const databaseUrl = process.env.SUPABASE_DB_URL;
      if (!databaseUrl) throw new Error('SUPABASE_DB_URL is required; run through `env:run`.');
      const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
      try {
        const functions = await sql<
          Array<{ definer: boolean; config: string[] | null; grantees: string[] }>
        >`
          select p.prosecdef as definer,
                 p.proconfig as config,
                 array(
                   select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                   from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where a.grantee <> p.proowner
                   order by 1
                 ) as grantees
          from pg_proc p
          where p.pronamespace = 'public'::regnamespace and p.proname = ${name}`;

        expect(functions).toEqual([
          { definer: false, config: ['search_path=""'], grantees: ['authenticated'] },
        ]);
      } finally {
        await sql.end();
      }
    },
  );

  it('writes the question as the caller, whatever the payload says about the author', async () => {
    const { data, error } = await authorClient.rpc('create_question_with_options', {
      ...directPayload(),
      p_question: { ...directPayload().p_question, created_by: outsider.user.id },
    });

    expect(error).toBeNull();
    expect(await stored(data ?? '')).toMatchObject({ created_by: author.user.id });
  });

  it('links a topic once, however often the list names it', async () => {
    const { data, error } = await authorClient.rpc('create_question_with_options', {
      ...directPayload(),
      p_topic_ids: [topicId, topicId],
    });

    expect(error).toBeNull();
    const links = await service
      .from('question_topic_assignments')
      .select('topic_id')
      .eq('question_id', data ?? '');
    expect(links.data).toEqual([{ topic_id: topicId }]);
  });

  it.each([
    ['an anonymous client', createAnonClient],
    ['the service role', createServiceClient],
  ])('gives %s no right to execute the function', async (_label, makeClient) => {
    const { error } = await makeClient().rpc('create_question_with_options', directPayload());

    expect(error?.message).toContain('permission denied for function');
  });

  it.each([
    ['a null question', { ...directPayload(), p_question: null }],
    ['a question that is not an object', { ...directPayload(), p_question: [] }],
    ['options that are not a list', { ...directPayload(), p_options: {} }],
    ['a null topic list', { ...directPayload(), p_topic_ids: null }],
  ])('refuses %s with 22023', async (_label, args) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the generated type forbids the values under test
    const { error } = await authorClient.rpc('create_question_with_options', args as never);

    expect(error?.code).toBe('22023');
  });
});

describe('create_questions_with_options (#1333)', () => {
  it('writes an item that carries both arrays', async () => {
    const { data, error } = await authorClient.rpc('create_questions_with_options', {
      p_items: [batchItem()],
    });

    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(await questionsInBank()).toContain(data?.[0]);
  });

  it('gives every copied question an RFC 4122 id', async () => {
    const { data, error } = await authorClient.rpc('create_questions_with_options', {
      p_items: [
        {
          question: { ...batchItem().question, content: `dup-${suiteId}-rfc-a` },
          options: [],
          topic_ids: [],
        },
        {
          question: { ...batchItem().question, content: `dup-${suiteId}-rfc-b` },
          options: [],
          topic_ids: [],
        },
      ],
    });

    expect(error).toBeNull();
    for (const id of data ?? []) expect(z.uuid().safeParse(id).success, id).toBe(true);
  });

  it('keeps every item with its own options and topics', async () => {
    const secondTopic = idOf(
      await service
        .from('topics')
        .insert({
          name: `dup-${suiteId}-second`,
          created_by: author.user.id,
          organization_id: orgId,
          visibility: 'personal',
        })
        .select('id')
        .single(),
    );

    const { data, error } = await authorClient.rpc('create_questions_with_options', {
      p_items: [
        {
          question: { ...batchItem().question, content: `dup-${suiteId}-first` },
          options: [{ content: 'first option', is_correct: true, order_index: 0 }],
          topic_ids: [topicId],
        },
        {
          question: { ...batchItem().question, content: `dup-${suiteId}-second` },
          options: [{ content: 'second option', is_correct: false, order_index: 0 }],
          topic_ids: [secondTopic],
        },
      ],
    });

    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    const first = requiredAt(data, 0, 'first copy');
    const second = requiredAt(data, 1, 'second copy');
    expect((await optionsOf(first)).map((option) => option.content)).toEqual(['first option']);
    expect((await optionsOf(second)).map((option) => option.content)).toEqual(['second option']);

    const links = await service
      .from('question_topic_assignments')
      .select('question_id, topic_id')
      .in('question_id', [first, second]);
    expect(links.data?.toSorted((a, b) => a.question_id.localeCompare(b.question_id))).toEqual(
      [
        { question_id: first, topic_id: topicId },
        { question_id: second, topic_id: secondTopic },
      ].toSorted((a, b) => a.question_id.localeCompare(b.question_id)),
    );
  });

  it.each<[string, unknown]>([
    ['a payload that is not a list', { items: [batchItem()] }],
    ['an item with no options key', { question: batchItem().question, topic_ids: [] }],
    ['an item with no topic_ids key', { question: batchItem().question, options: [] }],
    ['an item whose topic_ids is not a list', { ...batchItem(), topic_ids: {} }],
  ])('refuses %s with 22023 and writes nothing', async (_label, pItems) => {
    const inBank = await questionsInBank();

    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the generated type forbids the values under test
    const { error } = await authorClient.rpc('create_questions_with_options', {
      p_items: pItems,
    } as never);

    expect(error?.code).toBe('22023');
    expect(await questionsInBank()).toEqual(inBank);
  });
});
