import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';
import { createClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import type { Database } from '@studiq/server/types/database';

/** #1819: a quiz item cannot link a question of another organisation, on any client write. */

const PASSWORD = 'QuizOrgCheck1!';

const item = (questionId: string, index: number) => ({
  question_id: questionId,
  order_index: index,
  points: 1,
});

describe('quiz item organisation check (#1819)', () => {
  const service = createTypedServiceClient();
  const tag = `zz1819-${Date.now()}`;
  const client = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  let teacher: TestUserFixture;
  let orgId: string;
  let foreignOrgId: string;
  let quizId: string;
  let own: string;
  let personal: string;
  let foreign: string;

  async function question(organizationId: string | null) {
    const bank = await service
      .from('question_banks')
      .insert({ organization_id: organizationId, created_by: teacher.id, name: tag })
      .select('id')
      .single();
    if (bank.error) throw new Error(bank.error.message);
    const { data, error } = await service
      .from('questions')
      .insert({
        organization_id: organizationId,
        created_by: teacher.id,
        bank_id: bank.data.id,
        type: 'open',
        content: tag,
      })
      .select('id')
      .single();
    if (error) throw new Error(error.message);
    return data.id;
  }

  beforeAll(async () => {
    const org = await seedOrganization(tag);
    orgId = org.org.id;
    foreignOrgId = (await seedOrganization(`${tag}-foreign`)).org.id;
    teacher = await createTestUser({ role: 'educator', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: teacher.id,
      orgRoleId: org.teacherRoleId,
    });
    const signedIn = await client.auth.signInWithPassword({
      email: teacher.email,
      password: PASSWORD,
    });
    if (signedIn.error) throw new Error(signedIn.error.message);
    const quiz = await service
      .from('quizzes')
      .insert({ organization_id: orgId, created_by: teacher.id, name: tag })
      .select('id')
      .single();
    if (quiz.error) throw new Error(quiz.error.message);
    quizId = quiz.data.id;
    own = await question(orgId);
    personal = await question(null);
    // The teacher wrote it, so only the organisation can refuse it.
    foreign = await question(foreignOrgId);
  });

  afterAll(async () => {
    await service.from('quizzes').delete().eq('id', quizId);
    await service.from('questions').delete().eq('content', tag);
    await service.from('question_banks').delete().eq('name', tag);
    await cleanupOrganizationDeep(orgId);
    await cleanupOrganizationDeep(foreignOrgId);
    const { error } = await service.auth.admin.deleteUser(teacher.id);
    if (error) throw new Error(error.message);
  });

  const replace = (...ids: string[]) =>
    client.rpc('replace_quiz_questions', { p_quiz_id: quizId, p_questions: ids.map(item) });
  async function linked() {
    const { data, error } = await service
      .from('quiz_questions')
      .select('question_id')
      .eq('quiz_id', quizId)
      .order('order_index');
    if (error) throw new Error(error.message);
    return data.map((row) => row.question_id);
  }

  it('takes a question of the organisation and a personal one of the author', async () => {
    expect((await replace(own, personal)).error).toBeNull();
    expect(await linked()).toEqual([own, personal]);
  });

  it('refuses a foreign question in a replace and keeps the items', async () => {
    expect((await replace(own, foreign)).error?.code).toBe('42501');
    expect(await linked()).toEqual([own, personal]);
  });

  it('refuses a foreign question in a direct insert and update', async () => {
    const insert = await client
      .from('quiz_questions')
      .insert({ quiz_id: quizId, ...item(foreign, 2) });
    expect(insert.error?.code).toBe('42501');

    const update = await client
      .from('quiz_questions')
      .update({ question_id: foreign })
      .eq('quiz_id', quizId)
      .eq('question_id', own);
    expect(update.error?.code).toBe('42501');
    expect(await linked()).toEqual([own, personal]);
  });

  it('does not check a write of the service role', async () => {
    const { error } = await service
      .from('quiz_questions')
      .insert({ quiz_id: quizId, ...item(foreign, 2) });

    expect(error).toBeNull();
    expect(await linked()).toEqual([own, personal, foreign]);
  });

  it('keeps the trigger function a definer with an empty search_path', async () => {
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
        where p.pronamespace = 'public'::regnamespace
          and p.proname = 'check_quiz_question_organization'`;

      expect(functions).toEqual([
        { definer: true, config: ['search_path=""'], grantees: ['service_role'] },
      ]);
    } finally {
      await sql.end();
    }
  });
});
