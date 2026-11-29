import { createClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { asJson, json } from '#test/helpers/json';
import { FIXTURE_MODEL_ANSWER } from '#test/helpers/question-text';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  cleanupQuestions,
  cleanupQuizAttempts,
  cleanupTeacherAssignments,
  createServiceClient,
  mockUser,
  seedGroupMembership,
  seedOrgMembership,
} from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  requiredAt,
} from '#test/integration/test-utils';
import { POST as attemptPost } from '@/app/(backend)/api/v1/quiz/[attemptId]/route';
import { POST as quizNew } from '@/app/(backend)/api/v1/quiz/new/route';
import { GET as overviewGet } from '@/app/(backend)/api/v1/stats/student/overview/route';
import { GET as studentStatsGet } from '@/app/(backend)/api/v1/stats/student/route';
import { POST as createAssignmentPost } from '@/app/(backend)/api/v1/teacher/assignments/route';
import { POST as addQuestionsPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/questions/route';
import { POST as publishPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/publish/route';
import { PUT as targetsPut } from '@/app/(backend)/api/v1/teacher/assignments/[id]/targets/route';

// #1596: a published assessment seals an item by hiding its `questions` row from the learner (R1).
// The student stats and the dashboard activity derived the practice denominator from the caller's
// client, so the join lost the sealed item and the attempt lost its denominator: `/stats/student`
// dropped the attempt from the timeline and the overview reported a completed quiz with no score.
// Both now count with the service role, the same way the attempt list does (#1209).

const SEEDED_PASSWORD = 'Seed4Test!';

interface StudentStatsPayload {
  totalQuizzes: number;
  avgScore: number | null;
  bestScore: number | null;
  attemptsOverTime: Array<{ score: number; total: number; percentage: number }>;
}

interface OverviewPayload {
  activity: Array<{ kind: string; attemptId: string | null; scorePct: number | null }>;
}

/** The next request runs as this user. */
function as(user: BeforeResult['user']): void {
  mockUser(user);
}

/**
 * The next request carries the user's own JWT, so PostgREST applies RLS exactly as it does for a
 * signed-in browser. The seal is an RLS policy, so a service-role mock would hide the regression.
 */
async function asRealSession(user: BeforeResult['user']): Promise<void> {
  const session = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { error } = await session.auth.signInWithPassword({
    email: user.email,
    password: SEEDED_PASSWORD,
  });
  if (error) throw new Error(`sign-in failed for ${user.email}: ${error.message}`);
  vi.mocked(supabaseModule.createClient).mockResolvedValue(session);
}

function FUTURE(): string {
  return new Date(Date.now() + 2 * 86_400_000).toISOString();
}

function PAST(): string {
  return new Date(Date.now() - 60_000).toISOString();
}

describe('A sealed practice item keeps the student denominator (#1596)', () => {
  const service = createServiceClient();

  let teacher!: BeforeResult;
  let student!: BeforeResult;
  let orgId!: string;
  let groupId!: string;
  let bankId!: string;
  let assignmentId!: string;

  /** Two closed items and one open: the practice denominator is the two closed ones. */
  let correctItem!: string;
  let wrongItem!: string;
  let openItem!: string;
  let attemptId!: string;
  /** Both option ids of every mcq, so each closed item answers right or wrong on purpose. */
  const optionKeys = new Map<string, { correct: string; wrong: string }>();

  const cookie = () => ({ active_org_id: orgId });

  /** One item plus its options, inserted with the service role: this test is not about authoring. */
  async function insertItem(bank: string, type: 'open' | 'mcq', content: string): Promise<string> {
    const { data: item, error } = await service
      .from('questions')
      .insert({
        organization_id: orgId,
        created_by: teacher.user.id,
        bank_id: bank,
        type,
        content,
        ...(type === 'open' ? { model_answer: FIXTURE_MODEL_ANSWER } : {}),
        visibility: 'group',
      })
      .select('id')
      .single();
    if (error) throw new Error(`question: ${error.message}`);
    if (type === 'open') return asJson<{ id: string }>(item).id;

    const { data: rows, error: optionError } = await service
      .from('question_options')
      .insert([
        { question_id: item.id, content: `${content}-correct`, is_correct: true, order_index: 0 },
        {
          question_id: item.id,
          content: `${content}-distractor`,
          is_correct: false,
          order_index: 1,
        },
      ])
      .select('id, is_correct');
    if (optionError) throw new Error(`options: ${optionError.message}`);
    const created = asJson<{ id: string; is_correct: boolean }[]>(rows);
    const correct = created.find((option) => option.is_correct);
    const wrong = created.find((option) => !option.is_correct);
    if (!correct || !wrong) throw new Error('the inserted mcq has no key');
    optionKeys.set(asJson<{ id: string }>(item).id, { correct: correct.id, wrong: wrong.id });
    return asJson<{ id: string }>(item).id;
  }

  async function servedIds(id: string): Promise<string[]> {
    const { data, error } = await service
      .from('quiz_attempt_questions')
      .select('question_id')
      .eq('attempt_id', id);
    if (error) throw new Error(`served ids: ${error.message}`);
    return asJson<{ question_id: string | null }[]>(data).flatMap((row) =>
      row.question_id ? [row.question_id] : [],
    );
  }

  /** Opens a practice draw over `count` items of the test bank. */
  async function startPractice(count: number): Promise<string> {
    as(student.user);
    const request = createNextRequest(
      'http://localhost/api/v1/quiz/new',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bankId, questionTypes: ['mcq', 'open'], questionCount: count }),
      },
      cookie(),
    );
    const response = await quizNew(request);
    expect(response.status, await response.clone().text()).toBe(201);
    return (await json<{ data: { id: string } }>(response)).data.id;
  }

  /** One right closed answer, one wrong, and the open item: the attempt scores 1 of 2. */
  async function completeAttempt(id: string): Promise<void> {
    const correctKey = optionKeys.get(correctItem);
    const wrongKey = optionKeys.get(wrongItem);
    if (!correctKey || !wrongKey) throw new Error('the closed items have no keys');
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${id}`,
      { attemptId: id },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answers: [
            { questionId: correctItem, selectedAnswerId: correctKey.correct },
            { questionId: wrongItem, selectedAnswerId: wrongKey.wrong },
            { questionId: openItem, textAnswer: 'Krótka odpowiedź otwarta.' },
          ],
        }),
      },
      cookie(),
    );
    const response = await attemptPost(request, { params });
    expect(response.status, await response.clone().text()).toBe(200);
  }

  async function studentStats(): Promise<StudentStatsPayload> {
    await asRealSession(student.user);
    const response = await studentStatsGet(
      createNextRequest('http://localhost/api/v1/stats/student', {}, cookie()),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return (await json<{ data: StudentStatsPayload }>(response)).data;
  }

  async function overview(): Promise<OverviewPayload> {
    await asRealSession(student.user);
    const response = await overviewGet(
      createNextRequest('http://localhost/api/v1/stats/student/overview', {}, cookie()),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return (await json<{ data: OverviewPayload }>(response)).data;
  }

  /** The sealed item as the student's own session reads it; the seal is an RLS policy. */
  async function visibleToStudent(questionIds: string[]): Promise<string[]> {
    const session = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const { error } = await session.auth.signInWithPassword({
      email: student.email,
      password: SEEDED_PASSWORD,
    });
    if (error) throw new Error(`sign-in failed for ${student.email}: ${error.message}`);
    const { data, error: readError } = await session
      .from('questions')
      .select('id')
      .in('id', questionIds);
    if (readError) throw new Error(`question read: ${readError.message}`);
    return asJson<{ id: string }[]>(data).map((row) => row.id);
  }

  /** The activity row of the practice attempt. */
  async function practiceActivity(): Promise<OverviewPayload['activity'][number]> {
    const { activity } = await overview();
    const row = activity.find((entry) => entry.attemptId === attemptId);
    if (!row) throw new Error('the overview is missing the practice attempt');
    return row;
  }

  beforeAll(async () => {
    teacher = await before({ role: 'educator', org: true, groups: 1, questions: 4 });
    student = await before({ role: 'student' });
    if (!teacher.orgId) throw new Error('the teacher fixture has no organisation');
    orgId = teacher.orgId;
    groupId = requiredAt(teacher.groups, 0, 'the seeded group');

    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    await seedOrgMembership({
      organizationId: orgId,
      userId: student.user.id,
      orgRoleId: asJson<{ id: string }>(memberRole).id,
    });
    await seedGroupMembership({ groupId, userId: student.user.id, role: 'member' });

    // A dedicated bank makes the draw exact: three items and a count of three serve all of them.
    const stamp = Date.now();
    const { data: bank, error: bankError } = await service
      .from('question_banks')
      .insert({
        organization_id: orgId,
        created_by: teacher.user.id,
        name: `stats-seal-${stamp}`,
        visibility: 'group',
      })
      .select('id')
      .single();
    if (bankError) throw new Error(`bank: ${bankError.message}`);
    bankId = asJson<{ id: string }>(bank).id;
    await service.from('bank_groups').insert({ bank_id: bankId, group_id: groupId });

    correctItem = await insertItem(bankId, 'mcq', `stats-seal-correct-${stamp}`);
    wrongItem = await insertItem(bankId, 'mcq', `stats-seal-wrong-${stamp}`);
    openItem = await insertItem(bankId, 'open', `stats-seal-open-${stamp}`);

    attemptId = await startPractice(3);
    const served = await servedIds(attemptId);
    expect(served.toSorted(), 'the draw serves the three test items').toEqual(
      [correctItem, wrongItem, openItem].toSorted(),
    );
    await completeAttempt(attemptId);

    // Bind the item the student answered right: the seal would take that score out of view while
    // the attempt keeps it.
    as(teacher.user);
    const created = await createAssignmentPost(
      createNextRequest(
        'http://localhost/api/v1/teacher/assignments',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: `stats-seal-${stamp}`, deadline: FUTURE() }),
        },
        cookie(),
      ),
    );
    expect(created.status, await created.clone().text()).toBe(201);
    assignmentId = (await json<{ data: { id: string } }>(created)).data.id;

    const added = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/questions`,
      { id: assignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionIds: [correctItem] }),
      },
      cookie(),
    );
    expect(
      (await addQuestionsPost(added.request, { params: added.params })).status,
      'the item binds to the run',
    ).toBe(200);

    const targets = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/targets`,
      { id: assignmentId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupIds: [groupId] }),
      },
      cookie(),
    );
    expect((await targetsPut(targets.request, { params: targets.params })).status).toBe(200);

    const published = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/publish`,
      { id: assignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledgeExposure: true }),
      },
      cookie(),
    );
    const publishResponse = await publishPost(published.request, { params: published.params });
    expect(publishResponse.status, await publishResponse.clone().text()).toBe(200);
  });

  afterAll(async () => {
    await cleanupTeacherAssignments(teacher.user.id);
    await cleanupQuizAttempts(student.user.id);
    await cleanupQuestions(teacher.user.id, 'stats-seal-');
    await service.from('question_banks').delete().eq('id', bankId);
    await cleanupOrganizationDeep(orgId);
  });

  it('keeps the sealed item in the denominator while the assessment is live', async () => {
    // The fixture is only meaningful while the seal applies to this student.
    expect(await visibleToStudent([correctItem]), 'the live run hides the item (R1)').toEqual([]);

    const stats = await studentStats();
    expect(stats.totalQuizzes).toBe(1);
    expect(stats.attemptsOverTime).toHaveLength(1);
    expect(stats.attemptsOverTime[0]).toMatchObject({ score: 1, total: 2, percentage: 50 });
    expect(stats.avgScore, 'the attempt stays in the average').toBe(50);
    expect(stats.bestScore).toBe(50);

    expect(await practiceActivity()).toMatchObject({ kind: 'quiz_completed', scorePct: 50 });
  });

  it('keeps the same numbers once the window closes', async () => {
    await service.from('teacher_assignments').update({ deadline: PAST() }).eq('id', assignmentId);
    expect(await visibleToStudent([correctItem]), 'the closed window serves the item').toEqual([
      correctItem,
    ]);

    const stats = await studentStats();
    expect(stats.attemptsOverTime[0]).toMatchObject({ score: 1, total: 2, percentage: 50 });
    expect(stats.avgScore).toBe(50);
    expect(stats.bestScore).toBe(50);
    expect(await practiceActivity()).toMatchObject({ scorePct: 50 });
  });
});
