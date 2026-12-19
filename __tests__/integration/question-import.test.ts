import type { Json } from '@studiq/server/types/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { type BeforeResult, before, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  signInClient,
} from '#test/integration/helpers';

// #1836: the import is one database function, so a failure leaves nothing behind.

const service = createServiceClient();
const tag = crypto.randomUUID().slice(0, 8);

const item = (content: string, type = 'mcq') => ({
  type,
  content: `import-${tag}-${content}`,
  explanation: 'Fixture explanation that is long enough to teach something.',
  topics: [`Import-${tag}`],
  answers: [
    { content: 'a', isCorrect: true },
    { content: 'b', isCorrect: false },
  ],
});

describe('import_bank_questions (#1836)', () => {
  let teacher: BeforeResult;
  let outsider: BeforeResult;
  let student: TestUserFixture;
  let bankId: string;

  beforeAll(async () => {
    teacher = await before({ role: 'educator', org: true, questions: 1, members: { count: 1 } });
    outsider = await before({ role: 'educator', org: true });
    const member = teacher.memberUsers[0];
    if (!member) throw new Error('the seeded organisation has no student member');
    student = member;
    const { data } = await service
      .from('questions')
      .select('bank_id')
      .eq('id', teacher.created.questions[0] ?? '')
      .single();
    bankId = asJson<{ bank_id: string }>(data).bank_id;
  });

  afterAll(async () => {
    for (const orgId of [teacher.orgId, outsider.orgId]) {
      if (orgId) await cleanupOrganizationDeep(orgId);
    }
  });

  async function counts() {
    const questions = await service
      .from('questions')
      .select('id, question_options(id), question_topic_assignments(topic_id)')
      .eq('bank_id', bankId);
    const rows = questions.data ?? [];
    const topics = await service
      .from('topics')
      .select('id', { count: 'exact', head: true })
      .eq('name', `Import-${tag}`);
    return {
      questions: rows.length,
      options: rows.reduce((total, row) => total + row.question_options.length, 0),
      links: rows.reduce((total, row) => total + row.question_topic_assignments.length, 0),
      topics: topics.count,
    };
  }

  async function importAs(user: TestUserFixture, questions: Json[]) {
    const client = await signInClient(user);
    return client.rpc('import_bank_questions', { p_bank_id: bankId, p_questions: questions });
  }

  it('leaves no question, option, link or topic behind when one row is refused', async () => {
    const start = await counts();

    const { error } = await importAs(teacher.user, [item('good'), item('bad', 'no-such-type')]);

    expect(error).not.toBeNull();
    expect(await counts()).toEqual(start);
  });

  it('rolls the question back when the options insert fails', async () => {
    const start = await counts();
    const badOption = {
      ...item('bad-option'),
      answers: [{ content: 'a', isCorrect: 'not-a-boolean' }],
    };

    const { error } = await importAs(teacher.user, [item('good-option'), badOption]);

    expect(error).not.toBeNull();
    expect(await counts()).toEqual(start);
  });

  it('refuses a direct RPC call from a same-org member without the permissions', async () => {
    const start = await counts();

    const { error } = await importAs(student, [item('forbidden')]);

    expect(error?.code).toBe('42501');
    expect(await counts()).toEqual(start);
  });

  it('writes nothing into a bank the caller cannot see', async () => {
    const start = await counts();

    const { error } = await importAs(outsider.user, [item('foreign')]);

    expect(error?.code).toBe('P0002');
    expect(await counts()).toEqual(start);
  });

  it('writes the questions, their options and one topic link each', async () => {
    const start = await counts();

    const { data, error } = await importAs(teacher.user, [item('one'), item('two')]);

    expect(error).toBeNull();
    expect(data).toEqual({ imported: 2 });
    expect(await counts()).toEqual({
      questions: start.questions + 2,
      options: start.options + 4,
      links: start.links + 2,
      topics: 1,
    });

    const written = await service
      .from('questions')
      .select('question_options(order_index), question_topic_assignments(topic_id)')
      .eq('bank_id', bankId)
      .like('content', `import-${tag}-%`);
    expect(written.data).toHaveLength(2);
    for (const row of written.data ?? []) {
      expect(row.question_options).toHaveLength(2);
      expect(row.question_topic_assignments).toHaveLength(1);
    }
  });
});
