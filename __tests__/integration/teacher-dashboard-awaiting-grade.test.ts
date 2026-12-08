import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { publishAndServe, type ServedItem } from '#test/helpers/served-items';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';

// #1303: both dashboard readers use the rule of the results list. An attempt waits for a grade only
// for a served item, still published as open, that has no points and has an answer or a photo.
// An organisation of its own makes the group row exact, average included, and keeps these rows
// out of the totals that `teacher-dashboard-rpcs` reads for the seeded teacher.

const MARK = `zz1303-${Date.now()}`;

async function signIn(email: string, password: string) {
  const client = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
  return client;
}

describe('teacher dashboard awaiting grade (#1303)', () => {
  const service = createSeedDb();
  let teacher: SupabaseClient<Database>;
  let student: SupabaseClient<Database>;
  let learner: TestUserFixture;
  let orgId: string;
  let teacherId: string;
  let bankId: string;
  let groupId: string;
  let openId: string;
  let mcqId: string;

  beforeAll(async () => {
    const org = await seedOrganization(MARK);
    orgId = org.org.id;
    const staff = await createTestUser({ role: 'educator' });
    learner = await createTestUser({ role: 'student' });
    teacherId = staff.id;
    teacher = await signIn(staff.email, staff.password!);
    student = await signIn(learner.email, learner.password!);
    await seedOrgMembership({
      organizationId: orgId,
      userId: teacherId,
      orgRoleId: org.teacherRoleId,
    });
    await seedOrgMembership({
      organizationId: orgId,
      userId: learner.id,
      orgRoleId: org.memberRoleId,
    });

    const group = await service
      .from('groups')
      .insert({ organization_id: orgId, name: MARK, created_by: teacherId })
      .select('id')
      .single();
    if (group.error) throw new Error(group.error.message);
    groupId = group.data.id;
    const members = await service.from('group_members').insert([
      { group_id: groupId, user_id: teacherId, role: 'teacher' },
      { group_id: groupId, user_id: learner.id, role: 'member' },
    ]);
    if (members.error) throw new Error(members.error.message);

    const bank = await service
      .from('question_banks')
      .insert({ organization_id: orgId, name: MARK, created_by: teacherId })
      .select('id')
      .single();
    if (bank.error) throw new Error(bank.error.message);
    bankId = bank.data.id;

    const question = async (type: 'open' | 'mcq') => {
      const { data, error } = await service
        .from('questions')
        .insert({
          organization_id: orgId,
          created_by: teacherId,
          bank_id: bankId,
          type,
          content: `${MARK}-${type}`,
          visibility: 'group',
        })
        .select('id')
        .single();
      if (error) throw new Error(error.message);
      return data.id;
    };
    openId = await question('open');
    mcqId = await question('mcq');
  });

  afterEach(async () => {
    await service.from('quiz_attempts').delete().eq('user_id', learner.id);
    await service.from('teacher_assignments').delete().like('title', `${MARK}-%`);
  });

  afterAll(async () => {
    await service.from('questions').delete().in('id', [openId, mcqId]);
    // The organisation delete only detaches a bank, so the bank goes first.
    await service.from('question_banks').delete().eq('id', bankId);
    await cleanupOrganizationDeep(orgId);
    for (const id of [teacherId, learner.id]) {
      const { error } = await service.auth.admin.deleteUser(id);
      if (error) throw new Error(error.message);
    }
  });

  const open = (): ServedItem => ({ questionId: openId, type: 'open' });
  const mcq = (): ServedItem => ({ questionId: mcqId, type: 'mcq' });

  /** A submitted attempt of 1 of 2 points (50 %) on a new assignment of this organisation. */
  async function submit(items: ServedItem[]) {
    // The feed names an attempt after its assignment, and after its config once that is deleted:
    // one title in both places finds the row in either state.
    const title = `${MARK}-${crypto.randomUUID()}`;
    const assignment = await service
      .from('teacher_assignments')
      .insert({ created_by: teacherId, organization_id: orgId, title })
      .select('id')
      .single();
    if (assignment.error) throw new Error(assignment.error.message);
    const attempt = await service
      .from('quiz_attempts')
      .insert({
        user_id: learner.id,
        assignment_id: assignment.data.id,
        score: 1,
        total_questions: 2,
        total_points: 2,
        completed_at: new Date().toISOString(),
        config: { title },
      })
      .select('id')
      .single();
    if (attempt.error) throw new Error(attempt.error.message);
    await publishAndServe(service, assignment.data.id, attempt.data.id, items);
    return { assignmentId: assignment.data.id, attemptId: attempt.data.id, title };
  }

  async function answer(attemptId: string, item: ServedItem, teacherPoints: number | null = null) {
    const { error } = await service.from('student_answers').insert({
      attempt_id: attemptId,
      question_id: item.questionId,
      question_type: item.type,
      teacher_points: teacherPoints,
    });
    if (error) throw new Error(error.message);
  }

  async function photo(attemptId: string) {
    const { error } = await service
      .from('assignment_answer_images')
      .insert({ attempt_id: attemptId, question_id: openId, image_url: `${MARK}.png` });
    if (error) throw new Error(error.message);
  }

  /** What both readers say about the learner, and the feed about the attempt named `title`. */
  async function readers(title?: string) {
    const params = { p_user_id: teacherId, p_organization_id: orgId };
    const [performance, feed] = await Promise.all([
      teacher.rpc('get_teacher_group_performance', params),
      teacher.rpc('get_teacher_activity_feed', { ...params, p_limit: 50 }),
    ]);
    if (performance.error) throw new Error(performance.error.message);
    if (feed.error) throw new Error(feed.error.message);
    const group = asJson<{
      groups: Array<{
        groupId: string;
        completedAttempts: number;
        awaitingGrade: number;
        avgScore: number | null;
      }>;
    }>(performance.data).groups.find((row) => row.groupId === groupId);
    const items = asJson<Array<{ title: string | null; needsGrading: boolean }>>(feed.data);
    return {
      completed: group?.completedAttempts,
      awaiting: group?.awaitingGrade,
      average: group?.avgScore,
      needsGrading: items.find((item) => item.title === title)?.needsGrading,
    };
  }

  const WAITS = { completed: 1, awaiting: 1, average: null, needsGrading: true };
  const SETTLED = { completed: 1, awaiting: 0, average: 50, needsGrading: false };

  it('waits for an open answer without points, and stops with 0 points', async () => {
    const { attemptId, title } = await submit([open()]);
    await answer(attemptId, open());
    expect(await readers(title)).toEqual(WAITS);

    await service.from('student_answers').update({ teacher_points: 0 }).eq('attempt_id', attemptId);
    expect(await readers(title)).toEqual(SETTLED);
  });

  it('waits for a photo without an answer row, until the item has points', async () => {
    const { attemptId, title } = await submit([open()]);
    await photo(attemptId);
    expect(await readers(title)).toEqual(WAITS);

    await answer(attemptId, open(), 0);
    expect(await readers(title)).toEqual(SETTLED);
  });

  it('does not wait for a skipped open item, also next to an answered choice item', async () => {
    const { attemptId, title } = await submit([open(), mcq()]);
    await answer(attemptId, mcq());

    expect(await readers(title)).toEqual(SETTLED);
  });

  it('does not wait for choice items without points', async () => {
    const { attemptId, title } = await submit([mcq()]);
    await answer(attemptId, mcq());

    expect(await readers(title)).toEqual(SETTLED);
  });

  it('does not wait for an answered item that was not served', async () => {
    const { attemptId, title } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('quiz_attempt_questions').delete().eq('attempt_id', attemptId);
    await service.from('quiz_attempts').update({ organization_id: orgId }).eq('id', attemptId);

    expect(await readers(title)).toEqual(SETTLED);
  });

  it('does not wait for an item that is no longer published on the assignment', async () => {
    const { assignmentId, attemptId, title } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('assignment_questions').delete().eq('assignment_id', assignmentId);

    expect(await readers(title)).toEqual(SETTLED);
  });

  it('reads the published type, not the type of the live question', async () => {
    // The live question is a choice item; the snapshot that the student sat is open.
    const sat: ServedItem = { questionId: mcqId, type: 'open' };
    const { attemptId, title } = await submit([sat]);
    await answer(attemptId, sat);

    expect(await readers(title)).toEqual(WAITS);
  });

  it('leaves an attempt of a deleted assignment out of the wait and of the average', async () => {
    const { assignmentId, attemptId, title } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('teacher_assignments').delete().eq('id', assignmentId);

    expect(await readers(title)).toEqual({
      completed: 1,
      awaiting: 0,
      average: null,
      needsGrading: false,
    });
  });

  it('judges each item of an attempt on its own rows and photos', async () => {
    const second: ServedItem = { questionId: mcqId, type: 'open' };
    const { attemptId, title } = await submit([open(), second]);
    // One item is graded and has a photo; the other one is skipped.
    await answer(attemptId, open(), 1);
    await photo(attemptId);
    expect(await readers(title)).toEqual(SETTLED);

    // The graded item does not settle the other one.
    await answer(attemptId, second);
    expect(await readers(title)).toEqual(WAITS);
  });

  it('does not let the rows of another attempt settle or hold an attempt', async () => {
    const graded = await submit([open()]);
    await answer(graded.attemptId, open(), 1);
    await photo(graded.attemptId);
    const ungraded = await submit([open()]);
    await answer(ungraded.attemptId, open());
    await submit([open()]); // skipped

    expect(await readers()).toMatchObject({ completed: 3, awaiting: 1, average: 50 });
  });

  it('keeps a practice quiz, which has no assignment, in the average', async () => {
    const { error } = await service.from('quiz_attempts').insert({
      user_id: learner.id,
      organization_id: orgId,
      score: 1,
      total_questions: 2,
      completed_at: new Date().toISOString(),
      config: { title: `${MARK}-practice` },
    });
    expect(error).toBeNull();

    expect(await readers(`${MARK}-practice`)).toEqual(SETTLED);
  });

  it('does not wait for an item published without a snapshot', async () => {
    const legacy: ServedItem = { ...open(), snapshot: false };
    const { attemptId, title } = await submit([legacy]);
    await answer(attemptId, legacy);

    expect(await readers(title)).toEqual(SETTLED);
  });

  async function assignmentOf(attemptId: string) {
    const { data, error } = await service
      .from('quiz_attempts')
      .select('assignment_id')
      .eq('id', attemptId)
      .single();
    if (error) throw new Error(error.message);
    return data.assignment_id;
  }

  it('does not let the learner detach or move an attempt', async () => {
    const own = await submit([open()]);
    const other = await submit([open()]);

    for (const assignment_id of [null, other.assignmentId]) {
      const { error } = await student
        .from('quiz_attempts')
        .update({ assignment_id })
        .eq('id', own.attemptId);
      expect(error?.code).toBe('42501');
    }
    expect(await assignmentOf(own.attemptId)).toBe(own.assignmentId);
  });

  it('still detaches the attempt when a signed-in teacher deletes the assignment', async () => {
    const { assignmentId, attemptId } = await submit([open()]);

    const deleted = await teacher
      .from('teacher_assignments')
      .delete()
      .eq('id', assignmentId)
      .select('id');

    expect(deleted.error).toBeNull();
    expect(deleted.data).toHaveLength(1);
    expect(await assignmentOf(attemptId)).toBeNull();
  });

  it('gives no client role the helper that holds the rule', async () => {
    const { attemptId, assignmentId } = await submit([open()]);

    const { error } = await teacher.rpc('attempt_awaits_grade', {
      p_attempt_id: attemptId,
      p_assignment_id: assignmentId,
      p_organization_id: orgId,
    });

    expect(error?.code).toBe('42501');
  });

  it('gives no anonymous caller the helper either', async () => {
    const anon = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const { attemptId, assignmentId } = await submit([open()]);

    const { error } = await anon.rpc('attempt_awaits_grade', {
      p_attempt_id: attemptId,
      p_assignment_id: assignmentId,
      p_organization_id: orgId,
    });

    expect(error?.code).toBe('42501');
  });
});
