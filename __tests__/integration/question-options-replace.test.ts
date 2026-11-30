import type { Database, Json } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fixtureExplanation } from '#test/helpers/question-text';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  cleanupQuestions,
  createAnonClient,
  createServiceClient,
  mockSignedInUser,
  seedOrgMembership,
  signInClient,
} from '#test/integration/helpers';
import { createNextRequestWithParams, requiredAt } from '#test/integration/test-utils';
import { PUT } from '@/app/(backend)/api/v1/questions/[id]/route';

/**
 * `replace_question_options` (#1647): the answers of a question change in one transaction. The
 * RPC runs as a signed-in user here, as it does in the app: `service_role` may not execute it.
 */

/** The only SQL surface, for a trigger and a held lock. Never a database that is not local. */
const localDatabaseUrl = (() => {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) return null;
  const { hostname } = new URL(raw);
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? raw : null;
})();

/** A payload of the RPC; `content: null` is what the table refuses. */
const option = (content: string | null, isCorrect: boolean, order: number) => ({
  content,
  is_correct: isCorrect,
  order_index: order,
});

const setOf = (name: string) => [option(`${name}-a`, true, 0), option(`${name}-b`, false, 1)];

describe('replace_question_options (#1647)', () => {
  const service = createServiceClient();
  let author!: BeforeResult;
  let colleague!: TestUserFixture;
  let authorClient!: SupabaseClient<Database>;
  let questionId!: string;

  beforeAll(async () => {
    author = await before({ role: 'educator', org: true, questions: 1 });
    questionId = requiredAt(author.created.questions, 0, 'seeded question');
    authorClient = await signInClient(author.user);

    colleague = await createTestUser({ role: 'educator' });
    const { data: role, error } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', author.orgId ?? '')
      .eq('name', 'teacher')
      .single();
    if (error) throw new Error(error.message);
    await seedOrgMembership({
      organizationId: author.orgId ?? '',
      userId: colleague.id,
      orgRoleId: role.id,
    });
  });

  beforeEach(async () => {
    const { error: dropError } = await service
      .from('question_options')
      .delete()
      .eq('question_id', questionId);
    if (dropError) throw new Error(dropError.message);
    const { error } = await service.from('question_options').insert([
      { question_id: questionId, content: 'old-a', is_correct: true, order_index: 0 },
      { question_id: questionId, content: 'old-b', is_correct: false, order_index: 1 },
    ]);
    if (error) throw new Error(error.message);
  });

  afterAll(async () => {
    await cleanupQuestions(author.user.id, 'seed-question-');
    await cleanupOrganizationDeep(author.orgId ?? '');
  });

  async function stored() {
    const { data, error } = await service
      .from('question_options')
      .select('id, content, is_correct')
      .eq('question_id', questionId)
      .order('order_index', { ascending: true })
      .order('content', { ascending: true });
    if (error) throw new Error(error.message);
    return data;
  }

  const contents = async () => (await stored()).map((row) => row.content);

  async function version(): Promise<number> {
    const { data, error } = await service
      .from('questions')
      .select('version')
      .eq('id', questionId)
      .single();
    if (error) throw new Error(error.message);
    return data.version;
  }

  async function setStatus(status: 'open' | 'deleted') {
    const { error } = await service.from('questions').update({ status }).eq('id', questionId);
    if (error) throw new Error(error.message);
  }

  function replace(client: SupabaseClient<Database>, options: Json) {
    return client.rpc('replace_question_options', {
      p_question_id: questionId,
      p_options: options,
    });
  }

  async function putAnswers() {
    await mockSignedInUser(author.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/questions/${questionId}`,
      { id: questionId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        // `content` is sent too: an update with no column field answers 403 before the options.
        body: JSON.stringify({
          content: `seed-question-replaced-${Date.now()}`,
          explanation: fixtureExplanation('replace'),
          answers: [
            { content: 'new-a', isCorrect: false, orderIndex: 0 },
            { content: 'new-b', isCorrect: true, orderIndex: 1 },
          ],
        }),
      },
      { active_org_id: author.orgId ?? '' },
    );
    return PUT(request, { params });
  }

  it('replaces the options through the API and moves the version', async () => {
    const versionBefore = await version();

    const response = await putAnswers();

    expect(response.status, await response.clone().text()).toBe(200);
    expect((await stored()).map(({ content, is_correct }) => [content, is_correct])).toEqual([
      ['new-a', false],
      ['new-b', true],
    ]);
    expect(await version()).toBeGreaterThan(versionBefore);
  });

  it('keeps the old options and the version when an insert fails', async () => {
    const rows = await stored();
    const held = await version();

    const { error } = await replace(authorClient, [
      option('new-a', true, 0),
      option(null, false, 1),
    ]);

    expect(error?.code).toBe('23502');
    expect(await stored(), 'the same rows with the same ids').toEqual(rows);
    expect(await version()).toBe(held);
  });

  it.skipIf(!localDatabaseUrl)(
    'answers an error and keeps one set of options when the delete fails',
    async () => {
      const rows = await stored();
      const sql = postgres(localDatabaseUrl ?? '', { max: 1, onnotice: () => {} });
      const name = `test_fail_option_delete_${Date.now()}`;
      try {
        await sql.unsafe(`
          create function public.${name}() returns trigger language plpgsql as $fn$
          begin
            raise exception 'injected option delete failure';
          end;
          $fn$;
        `);
        await sql.unsafe(`
          create trigger ${name} before delete on public.question_options
          for each row when (old.question_id = '${questionId}'::uuid)
          execute function public.${name}()
        `);

        const response = await putAnswers();

        expect(response.status, await response.clone().text()).toBe(500);
        expect(await stored()).toEqual(rows);
      } finally {
        await sql.unsafe(`drop trigger if exists ${name} on public.question_options`);
        await sql.unsafe(`drop function if exists public.${name}()`);
        await sql.end({ timeout: 5 });
      }
    },
  );

  // RLS lets a same-organization teacher read and lock the row, and filters their delete without
  // an error. Only the author check stops an empty list from answering a success.
  it('refuses another member of the organization, also with an empty list', async () => {
    const colleagueClient = await signInClient(colleague);

    const { error } = await replace(colleagueClient, []);

    expect(error?.code).toBe('42501');
    expect(await contents()).toEqual(['old-a', 'old-b']);
  });

  it.each([
    ['an anonymous client', createAnonClient],
    ['the service role', createServiceClient],
  ])('gives %s no right to execute the function', async (_label, makeClient) => {
    const { error } = await replace(makeClient(), []);

    expect(error?.message).toContain('permission denied for function');
    expect(await contents()).toEqual(['old-a', 'old-b']);
  });

  it('refuses the author of a deleted question', async () => {
    await setStatus('deleted');
    try {
      const { error } = await replace(authorClient, []);

      expect(error?.code).toBe('42501');
      expect(await contents()).toEqual(['old-a', 'old-b']);
    } finally {
      await setStatus('open');
    }
  });

  // Without the check, `NULL` deletes every option and inserts none.
  it.each([
    ['null', null],
    ['an object', { content: 'new-a' }],
  ])('refuses %s in place of the list', async (_label, payload) => {
    const { error } = await replace(authorClient, payload);

    expect(error?.code).toBe('22023');
    expect(await contents()).toEqual(['old-a', 'old-b']);
  });

  // A question with no options and an empty list fire no version trigger, so only the lock of
  // the function itself can make the call wait.
  // The test limit is longer than the poll's: a missing lock fails on the count, not the clock.
  it.skipIf(!localDatabaseUrl)(
    'waits for the lock of the question row',
    async () => {
      const { error: dropError } = await service
        .from('question_options')
        .delete()
        .eq('question_id', questionId);
      if (dropError) throw new Error(dropError.message);
      const sql = postgres(localDatabaseUrl ?? '', { max: 2, onnotice: () => {} });
      let call: PromiseLike<{ error: unknown }> | undefined;
      let settled = false;
      try {
        await sql.begin(async (holder) => {
          await holder`select id from public.questions where id = ${questionId} for no key update`;
          call = replace(authorClient, []).then((result) => {
            settled = true;
            return result;
          });

          await expect
            .poll(
              async () => {
                const [row] = await sql<{ waiting: number }[]>`
                select count(*)::int as waiting from pg_stat_activity
                where wait_event_type = 'Lock' and query ilike '%replace_question_options%'
                  and pid <> pg_backend_pid()`;
                return row?.waiting;
              },
              { timeout: 3000, interval: 100 },
            )
            .toBe(1);
          expect(settled).toBe(false);
        });

        expect((await call)?.error).toBeNull();
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
    15_000,
  );

  it('leaves exactly one of two sets after concurrent calls', async () => {
    for (let round = 0; round < 10; round += 1) {
      const results = await Promise.all([
        replace(authorClient, setOf('first')),
        replace(authorClient, setOf('second')),
      ]);

      expect(results.map((result) => result.error)).toEqual([null, null]);
      expect([
        ['first-a', 'first-b'],
        ['second-a', 'second-b'],
      ]).toContainEqual((await contents()).toSorted());
    }
  });
});
