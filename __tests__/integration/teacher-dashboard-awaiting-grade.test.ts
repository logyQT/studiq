import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { publishAndServe, type ServedItem } from '#test/helpers/served-items';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import { seedOrgMembership } from '#test/integration/helpers';

// #1303: both dashboard readers use the rule of the results list. An attempt waits for a grade only
// for a served item, still published as open, that has no points and has an answer or a photo.
// A dedicated learner in a dedicated group makes the group row exact, average included.

const TEACHER_ID = '00000000-0000-4000-8001-000000000003'; // teacher1@dev.local
const ORG = '00000000-0000-4000-8000-000000000001';
const BANK = '00000000-0000-4000-8020-000000000001';
const MARK = `zz1303-${Date.now()}`;

describe('teacher dashboard awaiting grade (#1303)', () => {
  const service = createSeedDb();
  let teacher: SupabaseClient<Database>;
  let learner: TestUserFixture;
  let groupId: string;
  let openId: string;
  let mcqId: string;

  beforeAll(async () => {
    teacher = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const signedIn = await teacher.auth.signInWithPassword({
      email: 'teacher1@dev.local',
      password: 'pass',
    });
    if (signedIn.error) throw new Error(signedIn.error.message);

    learner = await createTestUser({ role: 'student' });
    const role = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', ORG)
      .eq('name', 'member')
      .single();
    if (role.error) throw new Error(role.error.message);
    await seedOrgMembership({ organizationId: ORG, userId: learner.id, orgRoleId: role.data.id });

    const group = await service
      .from('groups')
      .insert({ organization_id: ORG, name: MARK, created_by: TEACHER_ID })
      .select('id')
      .single();
    if (group.error) throw new Error(group.error.message);
    groupId = group.data.id;
    const members = await service.from('group_members').insert([
      { group_id: groupId, user_id: TEACHER_ID, role: 'teacher' },
      { group_id: groupId, user_id: learner.id, role: 'member' },
    ]);
    if (members.error) throw new Error(members.error.message);

    const question = async (type: 'open' | 'mcq') => {
      const { data, error } = await service
        .from('questions')
        .insert({
          organization_id: ORG,
          created_by: TEACHER_ID,
          bank_id: BANK,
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
    await service.from('groups').delete().eq('id', groupId);
    await service.from('questions').delete().in('id', [openId, mcqId]);
  });

  const open = (): ServedItem => ({ questionId: openId, type: 'open' });
  const mcq = (): ServedItem => ({ questionId: mcqId, type: 'mcq' });

  /** A submitted attempt of 1 of 2 points (50 %) on a new assignment of this organisation. */
  async function submit(items: ServedItem[]) {
    const assignment = await service
      .from('teacher_assignments')
      .insert({
        created_by: TEACHER_ID,
        organization_id: ORG,
        title: `${MARK}-${crypto.randomUUID()}`,
      })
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
        config: {},
      })
      .select('id')
      .single();
    if (attempt.error) throw new Error(attempt.error.message);
    await publishAndServe(service, assignment.data.id, attempt.data.id, items);
    return { assignmentId: assignment.data.id, attemptId: attempt.data.id };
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

  /** What both readers say about the one attempt of the learner. */
  async function readers() {
    const params = { p_user_id: TEACHER_ID, p_organization_id: ORG };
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
      needsGrading: items[0]?.needsGrading,
    };
  }

  const WAITS = { completed: 1, awaiting: 1, average: null, needsGrading: true };
  const SETTLED = { completed: 1, awaiting: 0, average: 50, needsGrading: false };

  it('waits for an open answer without points, and stops with 0 points', async () => {
    const { attemptId } = await submit([open()]);
    await answer(attemptId, open());
    expect(await readers()).toEqual(WAITS);

    await service.from('student_answers').update({ teacher_points: 0 }).eq('attempt_id', attemptId);
    expect(await readers()).toEqual(SETTLED);
  });

  it('waits for a photo without an answer row, until the item has points', async () => {
    const { attemptId } = await submit([open()]);
    await photo(attemptId);
    expect(await readers()).toEqual(WAITS);

    await answer(attemptId, open(), 0);
    expect(await readers()).toEqual(SETTLED);
  });

  it('does not wait for a skipped open item, also next to an answered choice item', async () => {
    const { attemptId } = await submit([open(), mcq()]);
    await answer(attemptId, mcq());

    expect(await readers()).toEqual(SETTLED);
  });

  it('does not wait for choice items without points', async () => {
    const { attemptId } = await submit([mcq()]);
    await answer(attemptId, mcq());

    expect(await readers()).toEqual(SETTLED);
  });

  it('does not wait for an answered item that was not served', async () => {
    const { attemptId } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('quiz_attempt_questions').delete().eq('attempt_id', attemptId);
    await service.from('quiz_attempts').update({ organization_id: ORG }).eq('id', attemptId);

    expect(await readers()).toEqual(SETTLED);
  });

  it('does not wait for an item that is no longer published on the assignment', async () => {
    const { assignmentId, attemptId } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('assignment_questions').delete().eq('assignment_id', assignmentId);

    expect(await readers()).toEqual(SETTLED);
  });

  it('reads the published type, not the type of the live question', async () => {
    // The live question is a choice item; the snapshot that the student sat is open.
    const sat: ServedItem = { questionId: mcqId, type: 'open' };
    const { attemptId } = await submit([sat]);
    await answer(attemptId, sat);

    expect(await readers()).toEqual(WAITS);
  });

  it('leaves an attempt of a deleted assignment out of the wait and of the average', async () => {
    const { assignmentId, attemptId } = await submit([open()]);
    await answer(attemptId, open());
    await service.from('teacher_assignments').delete().eq('id', assignmentId);

    expect(await readers()).toEqual({
      completed: 1,
      awaiting: 0,
      average: null,
      needsGrading: false,
    });
  });

  it('judges each item of an attempt on its own rows and photos', async () => {
    const second: ServedItem = { questionId: mcqId, type: 'open' };
    const { attemptId } = await submit([open(), second]);
    // One item is graded and has a photo; the other one is skipped.
    await answer(attemptId, open(), 1);
    await photo(attemptId);
    expect(await readers()).toEqual(SETTLED);

    // The graded item does not settle the other one.
    await answer(attemptId, second);
    expect(await readers()).toEqual(WAITS);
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
      organization_id: ORG,
      score: 1,
      total_questions: 2,
      completed_at: new Date().toISOString(),
      config: {},
    });
    expect(error).toBeNull();

    expect(await readers()).toEqual(SETTLED);
  });

  it('gives no client role the helper that holds the rule', async () => {
    const { attemptId, assignmentId } = await submit([open()]);

    const { error } = await teacher.rpc('attempt_awaits_grade', {
      p_attempt_id: attemptId,
      p_assignment_id: assignmentId,
      p_organization_id: ORG,
    });

    expect(error?.code).toBe('42501');
  });
});
