import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';
import { createSeedDb, seedTenantGraph, type SeedAccount } from '#test/helpers/tenant-seed';
import { type BeforeResult, before } from '#test/helpers/test-user';

// #1788: `get_teacher_problematic_questions` is SECURITY DEFINER, so no row policy protects what
// it reads. Its own predicates and grants are the tenant boundary, and they are asserted here
// against a real database. For each predicate there is one question that must stay out of the
// answer, so a predicate that is dropped or widened in any wording turns a case red.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const FUNCTION_NAME = 'get_teacher_problematic_questions';
const suiteId = crypto.randomUUID().slice(0, 8);

type Person = 'teacher' | 'colleague' | 'learner' | 'author' | 'foreign' | 'outsider';

const anonClient = () =>
  createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function signIn(account: BeforeResult): Promise<SupabaseClient<Database>> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({
    email: account.email,
    password: account.user.password ?? '',
  });
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  return client;
}

const account = (person: BeforeResult, orgRole: SeedAccount['orgRole']): SeedAccount => ({
  id: person.user.id,
  email: person.email,
  password: person.user.password ?? '',
  role: 'student',
  accountType: 'student',
  name: person.email,
  orgRole,
});

describe(`${FUNCTION_NAME} access (#1788)`, () => {
  const service = createSeedDb();
  let people: Record<Person, BeforeResult>;
  const questions = new Map<string, string>();
  let orgId = '';
  let foreignOrgId = '';
  let bankId = '';
  const banks: string[] = [];

  async function createBank(organizationId: string | null) {
    const bank = await service
      .from('question_banks')
      .insert({
        name: `definer-${banks.length}-${suiteId}`,
        created_by: people.teacher.user.id,
        organization_id: organizationId,
      })
      .select('id')
      .single();
    if (bank.error) throw bank.error;
    banks.push(bank.data.id);
    return bank.data.id;
  }

  async function seedOrg(label: string, owner: SeedAccount, members: SeedAccount[]) {
    const graph = await seedTenantGraph(service, {
      key: `definer-${label}-${suiteId}`,
      org: { id: crypto.randomUUID(), name: `definer-${label}-${suiteId}` },
      defaultGroup: null,
      extraGroups: [],
      owner,
      members,
      ownerOrgRole: 'teacher',
    });
    return graph.orgId!;
  }

  /** A question and one finished wrong answer to it, unless a field says otherwise. */
  async function seed(
    name: string,
    options: {
      author?: string;
      questionOrg?: string | null;
      status?: 'deleted';
      bank?: string;
      answeredBy?: string;
      stamp?: string | null;
      finished?: boolean;
    } = {},
  ) {
    const question = await service
      .from('questions')
      .insert({
        content: `${name}-${suiteId}`,
        type: 'mcq',
        explanation: fixtureExplanation(name),
        created_by: options.author ?? people.teacher.user.id,
        organization_id: options.questionOrg === undefined ? orgId : options.questionOrg,
        bank_id: options.bank ?? banks[options.questionOrg ? 2 : 1]!,
      })
      .select('id')
      .single();
    if (question.error) throw question.error;
    questions.set(question.data.id, name);

    const attempt = await service
      .from('quiz_attempts')
      .insert({
        user_id: options.answeredBy ?? people.learner.user.id,
        total_questions: 1,
        score: 0,
        config: {},
        organization_id: options.stamp === undefined ? orgId : options.stamp,
        completed_at: options.finished === false ? null : new Date().toISOString(),
      })
      .select('id')
      .single();
    if (attempt.error) throw attempt.error;
    const answer = await service
      .from('student_answers')
      .insert({ attempt_id: attempt.data.id, question_id: question.data.id, is_correct: false });
    if (answer.error) throw answer.error;

    // Deleted after the answer, as in the app.
    if (options.status) {
      const removed = await service
        .from('questions')
        .update({ status: options.status })
        .eq('id', question.data.id);
      if (removed.error) throw removed.error;
    }
  }

  /** The names of the seeded questions in one answer, sorted. */
  async function ask(
    client: SupabaseClient<Database>,
    userId: string,
    args: { p_organization_id?: string; p_bank_id?: string; p_personal_only?: boolean } = {},
  ) {
    const { data, error } = await client.rpc(FUNCTION_NAME, { p_user_id: userId, ...args });
    expect(error).toBeNull();
    return asJson<Array<{ id: string }>>(data)
      .map((row) => questions.get(row.id) ?? row.id)
      .toSorted();
  }

  beforeAll(async () => {
    const [teacher, colleague, learner, author, foreign, outsider] = await Promise.all([
      before({ role: 'student' }),
      before({ role: 'student' }),
      before({ role: 'student' }),
      before({ role: 'student' }),
      before({ role: 'student' }),
      before({ role: 'student' }),
    ]);
    people = { teacher, colleague, learner, author, foreign, outsider };
    orgId = await seedOrg('own', account(people.teacher, 'teacher'), [
      account(people.colleague, 'teacher'),
      account(people.learner, 'member'),
      account(people.author, 'member'),
    ]);
    foreignOrgId = await seedOrg('foreign', account(people.foreign, 'teacher'), [
      account(people.outsider, 'member'),
    ]);
    // The filtered bank, the bank of every other question, one of the other
    // organization, and the caller's personal bank (#1710).
    bankId = await createBank(orgId);
    await createBank(orgId);
    await createBank(foreignOrgId);
    const personalBankId = await createBank(null);

    await seed('plain', { bank: bankId });
    await seed('practice', { stamp: null });
    await seed('deleted', { status: 'deleted' });
    await seed('other-org-question', { questionOrg: foreignOrgId });
    await seed('other-org-attempt', { stamp: foreignOrgId });
    await seed('staff-answer', { answeredBy: people.colleague.user.id });
    await seed('unfinished', { finished: false });
    await seed('outsider-answer', { answeredBy: people.outsider.user.id, stamp: null });
    await seed('colleague-question', { author: people.colleague.user.id });
    await seed('member-question', { author: people.author.user.id });
    await seed('member-own-answer', {
      author: people.author.user.id,
      answeredBy: people.author.user.id,
    });
    await seed('foreign-question', { author: people.foreign.user.id });
    await seed('personal-question', { questionOrg: null, bank: personalBankId });
  });

  afterAll(async () => {
    const ids = [...questions.keys()];
    await service.from('student_answers').delete().in('question_id', ids);
    await service
      .from('quiz_attempts')
      .delete()
      .in(
        'user_id',
        Object.values(people).map((person) => person.user.id),
      );
    await service.from('questions').delete().in('id', ids);
    await service.from('question_banks').delete().in('id', banks);
    await service.from('organizations').delete().in('id', [orgId, foreignOrgId]);
  });

  it('gives a teacher only the rows of their own questions and learners', async () => {
    const teacher = await signIn(people.teacher);
    const id = people.teacher.user.id;

    expect(await ask(teacher, id, { p_organization_id: orgId })).toEqual(['plain', 'practice']);
    expect(await ask(teacher, id, { p_organization_id: orgId, p_bank_id: bankId })).toEqual([
      'plain',
    ]);
    // With no organization the stamp and the question organization no longer narrow.
    expect(await ask(teacher, id)).toEqual([
      'other-org-attempt',
      'other-org-question',
      'personal-question',
      'plain',
      'practice',
    ]);
  });

  // #1710: a NULL organization used to mean "every organization of the caller", so
  // a personal call named org questions and counted org learners. `p_personal_only`
  // is the explicit personal scope: no organisation, therefore no roster, therefore
  // no problem list.
  it('admits no learner and no org question in the personal scope (#1710)', async () => {
    const teacher = await signIn(people.teacher);
    const id = people.teacher.user.id;

    expect(await ask(teacher, id, { p_personal_only: true })).toEqual([]);
    // The same caller's personal question is reached only by the unfiltered call,
    // whose documented behaviour is unchanged.
    expect(await ask(teacher, id)).toContain('personal-question');
  });

  it('gives a member nothing, even for their own question', async () => {
    const member = await signIn(people.author);

    expect(await ask(member, people.author.user.id, { p_organization_id: orgId })).toEqual([]);
    expect(await ask(member, people.author.user.id)).toEqual([]);
  });

  it('gives a teacher of another organization nothing, and no one else’s answer', async () => {
    const foreign = await signIn(people.foreign);
    const id = people.foreign.user.id;

    expect(await ask(foreign, id, { p_organization_id: orgId })).toEqual([]);
    expect(await ask(foreign, id)).toEqual([]);
    const other = await foreign.rpc(FUNCTION_NAME, { p_user_id: people.teacher.user.id });
    expect(other.error?.code).toBe('42501');
  });

  it('answers the service role, without the caller’s own attempts', async () => {
    expect(await ask(service, people.author.user.id, { p_organization_id: orgId })).toEqual([
      'member-question',
    ]);
  });

  it('refuses an anonymous caller', async () => {
    const { error } = await anonClient().rpc(FUNCTION_NAME, { p_user_id: people.teacher.user.id });

    expect(error?.code).toBe('42501');
  });

  it('stays a definer with an empty search_path and two grantees', async () => {
    const databaseUrl = process.env.SUPABASE_DB_URL;
    // Fails and does not skip: a skipped security check is a green run on an unchecked database.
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
        where p.pronamespace = 'public'::regnamespace and p.proname = ${FUNCTION_NAME}`;

      // One row: a second overload would be a second door.
      expect(functions).toEqual([
        {
          definer: true,
          config: ['search_path=""'],
          grantees: ['authenticated', 'service_role'],
        },
      ]);
    } finally {
      await sql.end();
    }
  });
});
