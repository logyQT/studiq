import type { Database, Json } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson } from '#test/helpers/json';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';

// #1787: `get_teacher_quiz_stats` is SECURITY DEFINER, so the row policies do
// not run. Its own actor binding, organization and capability guards, roster,
// attempt stamp predicate, title lookup scoping and arithmetic are asserted
// against a real database with signed-in callers.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const FUNCTION_NAME = 'get_teacher_quiz_stats';
const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface QuizStatsRow {
  id: string;
  title: string | null;
  totalAttempts: number;
  avgScore: number;
  avgCompletionRate: number;
}

const anonClient = () =>
  createClient<Database>(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function signIn(user: TestUserFixture): Promise<SupabaseClient<Database>> {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password ?? '',
  });
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  return client;
}

describe(`${FUNCTION_NAME} access and parity (#1787)`, () => {
  const service = createTypedServiceClient();
  let teacher!: TestUserFixture;
  let learner!: TestUserFixture;
  let customReader!: TestUserFixture;
  let outsider!: TestUserFixture;
  let foreignTeacher!: TestUserFixture;

  let ownOrgId = '';
  let foreignOrgId = '';
  let ownAssignmentQuizId = '';
  let ownAssignmentPlainId = '';
  let ownAssignmentForeignQuizId = '';
  let foreignAssignmentId = '';

  let teacherSession!: SupabaseClient<Database>;
  let learnerSession!: SupabaseClient<Database>;
  let customSession!: SupabaseClient<Database>;
  let outsiderSession!: SupabaseClient<Database>;
  let foreignTeacherSession!: SupabaseClient<Database>;

  const userIds = () => [teacher.id, learner.id, customReader.id, outsider.id, foreignTeacher.id];

  async function insertAttempt(input: {
    userId: string;
    organizationId?: string | null;
    assignmentId?: string | null;
    config?: Record<string, Json> | null;
    score: number;
    totalQuestions: number;
    totalPoints?: number | null;
    completed?: boolean;
  }): Promise<string> {
    const { data, error } = await service
      .from('quiz_attempts')
      .insert({
        user_id: input.userId,
        organization_id: input.organizationId ?? null,
        assignment_id: input.assignmentId ?? null,
        config: input.config ?? null,
        score: input.score,
        total_questions: input.totalQuestions,
        total_points: input.totalPoints ?? null,
        completed_at: input.completed === false ? null : new Date().toISOString(),
      })
      .select('id')
      .single();
    if (error) throw new Error(`seed attempt: ${error.message}`);
    return data.id;
  }

  async function ask(
    session: SupabaseClient<Database>,
    organizationId = ownOrgId,
  ): Promise<QuizStatsRow[]> {
    const { data, error } = await session.rpc(FUNCTION_NAME, {
      p_organization_id: organizationId,
    });
    expect(error).toBeNull();
    return asJson<QuizStatsRow[]>(data);
  }

  const FOREIGN_EXPECTED: QuizStatsRow[] = [
    {
      id: 'Foreign Org Control',
      title: 'Foreign Org Control',
      totalAttempts: 1,
      avgScore: 100,
      avgCompletionRate: 100,
    },
  ];

  const EXPECTED: QuizStatsRow[] = [
    {
      id: 'RPC Clamp High',
      title: 'RPC Clamp High',
      totalAttempts: 1,
      avgScore: 100,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Clamp Low',
      title: 'RPC Clamp Low',
      totalAttempts: 1,
      avgScore: 0,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Config Title',
      title: 'RPC Config Title',
      totalAttempts: 3,
      avgScore: 66.25,
      avgCompletionRate: 67,
    },
    {
      id: 'RPC Null Org Practice',
      title: 'RPC Null Org Practice',
      totalAttempts: 1,
      avgScore: 50,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Plain Assignment',
      title: 'RPC Plain Assignment',
      totalAttempts: 1,
      avgScore: 50,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Quiz Name',
      title: 'RPC Quiz Name',
      totalAttempts: 1,
      avgScore: 75,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Stored Title',
      title: 'RPC Stored Title',
      totalAttempts: 1,
      avgScore: 90,
      avgCompletionRate: 100,
    },
    {
      id: 'RPC Zero Denominator',
      title: 'RPC Zero Denominator',
      totalAttempts: 1,
      avgScore: 0,
      avgCompletionRate: 100,
    },
    {
      id: '',
      title: null,
      totalAttempts: 2,
      avgScore: 50,
      avgCompletionRate: 100,
    },
  ];

  beforeAll(async () => {
    [teacher, learner, customReader, outsider, foreignTeacher] = await Promise.all([
      createTestUser({ role: 'educator' }),
      createTestUser({ role: 'student' }),
      createTestUser({ role: 'student' }),
      createTestUser({ role: 'student' }),
      createTestUser({ role: 'educator' }),
    ]);

    const [ownSeeded, foreignSeeded] = await Promise.all([
      seedOrganization(`quizstats-own-${tag}`),
      seedOrganization(`quizstats-foreign-${tag}`),
    ]);
    ownOrgId = ownSeeded.org.id;
    foreignOrgId = foreignSeeded.org.id;

    await seedOrgMembership({
      organizationId: ownOrgId,
      userId: teacher.id,
      orgRoleId: ownSeeded.teacherRoleId,
    });
    await seedOrgMembership({
      organizationId: ownOrgId,
      userId: learner.id,
      orgRoleId: ownSeeded.memberRoleId,
    });
    await seedOrgMembership({
      organizationId: foreignOrgId,
      userId: outsider.id,
      orgRoleId: foreignSeeded.memberRoleId,
    });
    await seedOrgMembership({
      organizationId: foreignOrgId,
      userId: foreignTeacher.id,
      orgRoleId: foreignSeeded.teacherRoleId,
    });

    const { data: customRole, error: customRoleError } = await service
      .from('org_roles')
      .insert({
        organization_id: ownOrgId,
        name: `quizstats-reader-${tag}`,
        display_name: 'Quiz stats reader',
        is_system: false,
      })
      .select('id')
      .single();
    if (customRoleError) throw new Error(`custom role: ${customRoleError.message}`);
    const { error: permissionError } = await service.from('org_role_permissions').insert({
      org_role_id: customRole.id,
      permission_key: 'stats.read',
      scope: 'group',
    });
    if (permissionError) throw new Error(`custom permission: ${permissionError.message}`);
    await seedOrgMembership({
      organizationId: ownOrgId,
      userId: customReader.id,
      orgRoleId: customRole.id,
    });

    const { data: ownQuiz, error: ownQuizError } = await service
      .from('quizzes')
      .insert({
        organization_id: ownOrgId,
        created_by: teacher.id,
        name: 'RPC Quiz Name',
      })
      .select('id')
      .single();
    if (ownQuizError) throw new Error(`own quiz: ${ownQuizError.message}`);

    const { data: foreignQuiz, error: foreignQuizError } = await service
      .from('quizzes')
      .insert({
        organization_id: foreignOrgId,
        created_by: foreignTeacher.id,
        name: 'Foreign Quiz Name',
      })
      .select('id')
      .single();
    if (foreignQuizError) throw new Error(`foreign quiz: ${foreignQuizError.message}`);

    const { data: assignments, error: assignmentsError } = await service
      .from('teacher_assignments')
      .insert([
        {
          organization_id: ownOrgId,
          created_by: teacher.id,
          title: 'RPC Assignment Title',
          quiz_id: ownQuiz.id,
        },
        {
          organization_id: ownOrgId,
          created_by: teacher.id,
          title: 'RPC Plain Assignment',
          quiz_id: null,
        },
        {
          organization_id: ownOrgId,
          created_by: teacher.id,
          title: '',
          quiz_id: foreignQuiz.id,
        },
        {
          organization_id: foreignOrgId,
          created_by: foreignTeacher.id,
          title: 'Foreign Assignment Title',
          quiz_id: foreignQuiz.id,
        },
      ])
      .select('id, title, organization_id');
    if (assignmentsError) throw new Error(`assignments: ${assignmentsError.message}`);
    ownAssignmentQuizId = assignments.find(
      (row) => row.organization_id === ownOrgId && row.title === 'RPC Assignment Title',
    )!.id;
    ownAssignmentPlainId = assignments.find(
      (row) => row.organization_id === ownOrgId && row.title === 'RPC Plain Assignment',
    )!.id;
    ownAssignmentForeignQuizId = assignments.find(
      (row) => row.organization_id === ownOrgId && row.title === '',
    )!.id;
    foreignAssignmentId = assignments.find((row) => row.organization_id === foreignOrgId)!.id;

    // Stored config title: two completed attempts 7/10 (70 %) and 5/8
    // (62.5 %), averaging 66.25, plus an unfinished attempt that enters
    // totalAttempts and completion only. A rounded average would report 66.
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Config Title' },
      score: 7,
      totalQuestions: 10,
    });
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Config Title' },
      score: 5,
      totalQuestions: 8,
    });
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Config Title' },
      score: 0,
      totalQuestions: 10,
      completed: false,
    });

    // Quiz name beats assignment title; total_points beats total_questions.
    await insertAttempt({
      userId: learner.id,
      assignmentId: ownAssignmentQuizId,
      score: 6,
      totalQuestions: 10,
      totalPoints: 8,
    });
    // Stored config title beats the quiz and assignment names.
    await insertAttempt({
      userId: learner.id,
      assignmentId: ownAssignmentQuizId,
      config: { title: 'RPC Stored Title' },
      score: 9,
      totalQuestions: 10,
      totalPoints: 10,
    });
    // No quiz behind the assignment: the assignment title is the display name.
    await insertAttempt({
      userId: learner.id,
      assignmentId: ownAssignmentPlainId,
      score: 2,
      totalQuestions: 4,
      totalPoints: 4,
    });
    // A NULL-org practice attempt of a roster learner is included.
    await insertAttempt({
      userId: learner.id,
      organizationId: null,
      config: { title: 'RPC Null Org Practice' },
      score: 5,
      totalQuestions: 10,
    });
    // A zero denominator is clamped to 1 and cannot raise an error or NaN.
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Zero Denominator' },
      score: 0,
      totalQuestions: 0,
    });
    // Scores above the denominator maximum and below zero clamp to 100 % and 0 %.
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Clamp High' },
      score: 12,
      totalQuestions: 10,
    });
    await insertAttempt({
      userId: learner.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Clamp Low' },
      score: -5,
      totalQuestions: 10,
    });

    // Excluded: a foreign-org stamp, an outsider learner, and the teacher.
    await insertAttempt({
      userId: learner.id,
      organizationId: foreignOrgId,
      config: { title: 'RPC Foreign Stamp' },
      score: 10,
      totalQuestions: 10,
    });
    await insertAttempt({
      userId: outsider.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Outsider' },
      score: 10,
      totalQuestions: 10,
    });
    await insertAttempt({
      userId: teacher.id,
      organizationId: ownOrgId,
      config: { title: 'RPC Teacher Own' },
      score: 10,
      totalQuestions: 10,
    });
    // Positive control: the foreign organization has a learner attempt, so its
    // teacher gets rows while the target-organization guard keeps it out of ours.
    await insertAttempt({
      userId: outsider.id,
      organizationId: foreignOrgId,
      config: { title: 'Foreign Org Control' },
      score: 10,
      totalQuestions: 10,
    });

    // An own-stamped attempt pointing at a foreign assignment must stay
    // untitled, not surface the foreign assignment title.
    const foreignAssignmentAttemptId = await insertAttempt({
      userId: learner.id,
      assignmentId: foreignAssignmentId,
      score: 2,
      totalQuestions: 4,
    });
    const { error: restampAssignmentError } = await service
      .from('quiz_attempts')
      .update({ organization_id: ownOrgId })
      .eq('id', foreignAssignmentAttemptId);
    if (restampAssignmentError) {
      throw new Error(`restamp foreign assignment attempt: ${restampAssignmentError.message}`);
    }

    // An own assignment with no title pointing at a foreign quiz must stay
    // untitled too, not use the foreign quiz name.
    await insertAttempt({
      userId: learner.id,
      assignmentId: ownAssignmentForeignQuizId,
      score: 2,
      totalQuestions: 4,
      totalPoints: 4,
    });

    [teacherSession, learnerSession, customSession, outsiderSession, foreignTeacherSession] =
      await Promise.all([
        signIn(teacher),
        signIn(learner),
        signIn(customReader),
        signIn(outsider),
        signIn(foreignTeacher),
      ]);
  });

  afterAll(async () => {
    await service.from('quiz_attempts').delete().in('user_id', userIds());
    await cleanupOrganizationDeep(ownOrgId);
    await cleanupOrganizationDeep(foreignOrgId);
    for (const id of userIds()) {
      await service.auth.admin.deleteUser(id).catch(() => {});
    }
  });

  it('returns the teacher aggregate with title precedence, arithmetic and stable order', async () => {
    expect(await ask(teacherSession)).toEqual(EXPECTED);
  });

  it('answers the service role with the same aggregate', async () => {
    const { data, error } = await service.rpc(FUNCTION_NAME, { p_organization_id: ownOrgId });

    expect(error).toBeNull();
    expect(asJson<QuizStatsRow[]>(data)).toEqual(EXPECTED);
  });

  it('allows a custom stats.read@group role', async () => {
    expect(await ask(customSession)).toEqual(EXPECTED);
  });

  it('returns an empty list for an own-scope member, even in their own organization', async () => {
    expect(await ask(learnerSession)).toEqual([]);
  });

  it('returns an empty list for a foreign-organization teacher without an error', async () => {
    expect(await ask(foreignTeacherSession, ownOrgId)).toEqual([]);
    // The same caller receives the populated foreign organization, proving the
    // tenant guard is what blocks its own-organization-targeted call.
    expect(await ask(foreignTeacherSession, foreignOrgId)).toEqual(FOREIGN_EXPECTED);
  });

  it('returns an empty list for a cross-tenant organization or an uncapable outsider', async () => {
    expect(await ask(customSession, foreignOrgId)).toEqual([]);
    expect(await ask(outsiderSession, ownOrgId)).toEqual([]);
  });
});
