import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  useRealSupabase,
  cleanupFlashcards,
  cleanupOrganizationDeep,
  cleanupQuestions,
  cleanupQuizAttempts,
  cleanupTeacherAssignments,
  mockUser,
  setOrgPlan,
} from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { GET as flashcardTeacherStatsGet } from '@/app/(backend)/api/v1/flashcards/stats/teacher/route';
import { GET as studentGet } from '@/app/(backend)/api/v1/stats/student/route';
import { GET as activityGet } from '@/app/(backend)/api/v1/stats/teacher/activity/route';
import { GET as quizzesGet } from '@/app/(backend)/api/v1/stats/teacher/quizzes/route';
import { GET as teacherGet } from '@/app/(backend)/api/v1/stats/teacher/route';

const suiteId = crypto.randomUUID().slice(0, 8);

interface ProblematicQuestion {
  id: string;
  correctRate: number;
  totalAnswers: number;
  bankId: string;
}

interface BySubjectRow {
  subjectId: string;
  subjectName: string | null;
  questionCount: number;
}

/** `GET /api/v1/stats/teacher` body — only the fields these tests read. */
interface TeacherStatsBody {
  success: boolean;
  error?: string;
  data: {
    totalQuestions: number;
    totalFlashcards: number;
    bySubject: BySubjectRow[];
    subject: {
      byType: Record<string, number>;
      problematicQuestions: ProblematicQuestion[];
    };
  };
}

/** `GET /api/v1/stats/student` body. */
interface StudentStatsBody {
  success: boolean;
  data: {
    totalQuizzes: number;
    avgScore: number | null;
    bestScore: number | null;
    flashcardsPracticed: number;
    attemptsOverTime: Array<{ score: number; total: number; percentage: number }>;
  };
}

interface QuizStatsRow {
  title: string | null;
  totalAttempts: number;
  avgScore: number;
  avgCompletionRate: number;
}

/** `GET /api/v1/stats/teacher/quizzes` body. */
interface QuizStatsBody {
  success: boolean;
  data: QuizStatsRow[];
}

/** Failure bodies only carry `success` (and sometimes `error`). */
interface StatsErrorBody {
  success: boolean;
  error?: string;
}

describe(`Stats Integration`, () => {
  let teacher!: BeforeResult;
  let student!: BeforeResult;
  let scopedTeacher!: BeforeResult;
  let member!: TestUserFixture;
  let outsider!: TestUserFixture;
  let noStats!: TestUserFixture;
  /** `stats.read` holder with no `stats.insights`: the free-personal control. */
  let unentitled!: TestUserFixture;
  let seedBankId!: string;
  let extraBankId!: string;

  const inOrgTitle = `seed-quizstats-in-org-${suiteId}`;
  const outsiderTitle = `seed-quizstats-outside-${suiteId}`;
  // Deliberately different from the assignment title so the row proves the
  // quiz name wins over the assignment title (#207).
  const quizName = `seed-quizstats-quiz-${suiteId}`;

  beforeAll(async () => {
    // Fresh educator with exactly 3 API-created questions + fresh student.
    teacher = await before({ role: 'educator', questions: 3 });
    student = await before({ role: 'student' });

    // Subject/type breakdown setup: the API-seeded questions all land in one
    // mcq bank; add a second bank holding a true_false + an open question so
    // the type split and the per-subject distribution can be exercised.
    const service = createTypedServiceClient();
    const { data: seededQuestions } = await service
      .from('questions')
      .select('id, bank_id')
      .in('id', teacher.created.questions);
    const seededBankId = seededQuestions?.[0]?.bank_id;
    if (!seededBankId) throw new Error('[setup] seeded question bank not found');
    seedBankId = seededBankId;

    const { data: extraBank, error: extraBankError } = await service
      .from('question_banks')
      .insert({
        created_by: teacher.user.id,
        name: `seed-bank-extra-${suiteId}`,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (extraBankError) {
      throw new Error(`[setup] extra bank insert failed: ${extraBankError.message}`);
    }
    extraBankId = extraBank.id;

    const { error: extraQuestionsError } = await service.from('questions').insert([
      {
        bank_id: extraBankId,
        created_by: teacher.user.id,
        type: 'true_false',
        content: `seed-question-extra-${suiteId}-0`,
      },
      {
        bank_id: extraBankId,
        created_by: teacher.user.id,
        type: 'open',
        content: `seed-question-extra-${suiteId}-1`,
      },
    ]);
    if (extraQuestionsError) {
      throw new Error(`[setup] extra questions insert failed: ${extraQuestionsError.message}`);
    }

    // Educator with an org holding exactly one student member — mirrors the
    // EDU-ST-02 classroom setup for the teacher-quiz-stats scoping check.
    // Membership is seeded directly (like the other group-scoping suites)
    // because only the org admin can add members via the API.
    scopedTeacher = await before({ role: 'educator', org: `quizstats-org-${suiteId}` });
    const orgId = scopedTeacher.orgId;
    if (!orgId) throw new Error('[setup] org not created');

    // Phase 5d: the activity read is gated on the `stats.insights`
    // entitlement, which the `launch` default plan does not carry — the
    // own-scope cases below pin the permission, so the org sits on `hub`.
    await setOrgPlan(orgId, 'hub');

    member = await createTestUser({ role: 'student' });
    outsider = await createTestUser({ role: 'student' });
    // A `member` role's profile excludes `stats.insights`, so the paid
    // surface reaches this member through their personal plan.
    const { error: memberPlanError } = await service
      .from('profiles')
      .update({ personal_plan_key: 'pro' })
      .eq('id', member.id);
    if (memberPlanError) throw new Error(`[setup] member plan: ${memberPlanError.message}`);

    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (!memberRole) throw new Error('[setup] member org role not found');

    const { error: membershipError } = await service.from('org_members').insert({
      organization_id: orgId,
      user_id: member.id,
      org_role_id: memberRole.id,
    });
    if (membershipError) {
      throw new Error(`[setup] org membership failed: ${membershipError.message}`);
    }

    // Phase 5d: the activity read is gated on the `stats.insights`
    // entitlement. The member template's `learner` profile resolves no paid
    // surface, so this fixture org's member role sits at `all` and the `hub`
    // plan set above supplies the key through the plan ceiling.
    const { error: profileError } = await service
      .from('org_roles')
      .update({ entitlement_profile: 'all' })
      .eq('organization_id', orgId)
      .eq('name', 'member');
    if (profileError) {
      throw new Error(`[setup] member role profile failed: ${profileError.message}`);
    }

    // 2b-6: a caller whose role carries no stats.read at any scope, to pin the
    // key gate (the persona gate these routes used to have is gone).
    noStats = await createTestUser({ role: 'student' });
    const { data: noStatsRole } = await service
      .from('org_roles')
      .insert({
        organization_id: orgId,
        name: `no-stats-${suiteId}`,
        display_name: 'No stats',
        is_system: false,
      })
      .select('id')
      .single();
    if (!noStatsRole) throw new Error('[setup] no-stats org role not found');
    const { error: noStatsPermError } = await service.from('org_role_permissions').insert({
      org_role_id: noStatsRole.id,
      permission_key: 'group.read',
      scope: 'group',
    });
    if (noStatsPermError) {
      throw new Error(`[setup] no-stats permission failed: ${noStatsPermError.message}`);
    }
    const { error: noStatsMembershipError } = await service.from('org_members').insert({
      organization_id: orgId,
      user_id: noStats.id,
      org_role_id: noStatsRole.id,
    });
    if (noStatsMembershipError) {
      throw new Error(`[setup] no-stats membership failed: ${noStatsMembershipError.message}`);
    }

    // Same `stats.read` permission as `member`, but on the free personal plan:
    // the control for the `stats.insights` gate.
    unentitled = await createTestUser({ role: 'student' });
    const { error: unentitledMembershipError } = await service.from('org_members').insert({
      organization_id: orgId,
      user_id: unentitled.id,
      org_role_id: memberRole.id,
    });
    if (unentitledMembershipError) {
      throw new Error(`[setup] unentitled membership failed: ${unentitledMembershipError.message}`);
    }

    const now = Date.now();
    // The assignment is built from a saved quiz, like the seeded EDU-ST-02
    // classroom assignment: `quiz_attempts.config` stays NULL for the attempts
    // started through it, so the name must come from this relation (#207).
    const { data: quiz, error: quizError } = await service
      .from('quizzes')
      .insert({
        organization_id: orgId,
        created_by: scopedTeacher.user.id,
        name: quizName,
      })
      .select('id')
      .single();
    if (quizError) throw new Error(`[setup] quiz insert failed: ${quizError.message}`);

    const { data: assignment, error: assignmentError } = await service
      .from('teacher_assignments')
      .insert({
        organization_id: orgId,
        created_by: scopedTeacher.user.id,
        quiz_id: quiz.id,
        title: `seed-quizstats-assignment-${suiteId}`,
        status: 'published',
      })
      .select('id')
      .single();
    if (assignmentError) {
      throw new Error(`[setup] assignment insert failed: ${assignmentError.message}`);
    }

    const { error } = await service.from('quiz_attempts').insert([
      {
        user_id: member.id,
        score: 8,
        total_questions: 10,
        config: { title: inOrgTitle },
        started_at: new Date(now - 60 * 60 * 1000).toISOString(),
        completed_at: new Date(now - 59 * 60 * 1000).toISOString(),
      },
      {
        // Assignment attempt: scored in points (max = total_points) and
        // config-less — the label comes from the assignment's quiz (#207).
        user_id: member.id,
        assignment_id: assignment.id,
        score: 6,
        total_points: 8,
        total_questions: 8,
        config: null,
        started_at: new Date(now - 50 * 60 * 1000).toISOString(),
        completed_at: new Date(now - 49 * 60 * 1000).toISOString(),
      },
      {
        user_id: outsider.id,
        score: 0,
        total_questions: 10,
        config: { title: outsiderTitle },
        started_at: new Date(now - 60 * 60 * 1000).toISOString(),
        completed_at: new Date(now - 59 * 60 * 1000).toISOString(),
      },
      {
        // Started but never finished (#212): counts as an attempt, never as a
        // completed one, and never contributes to avgScore.
        user_id: member.id,
        score: 3,
        total_questions: 10,
        config: { title: inOrgTitle },
        started_at: new Date(now - 30 * 60 * 1000).toISOString(),
        completed_at: null,
      },
    ]);
    if (error) throw new Error(`[setup] quiz attempts insert failed: ${error.message}`);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useRealSupabase();
  });

  afterAll(async () => {
    for (const user of [teacher.user, student.user]) {
      await cleanupQuestions(user.id, 'seed-question-');
      await cleanupFlashcards(user.id);
      await cleanupQuizAttempts(user.id);
    }
    await cleanupQuizAttempts(member.id);
    await cleanupQuizAttempts(outsider.id);
    await cleanupTeacherAssignments(scopedTeacher.user.id);
    if (scopedTeacher.orgId) await cleanupOrganizationDeep(scopedTeacher.orgId);
  });

  describe('GET /api/v1/stats/teacher', () => {
    it('returns teacher stats', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher');
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.totalQuestions).toBeDefined();
      expect(body.data.totalFlashcards).toBeDefined();
    });

    it('returns totals plus the type and subject breakdowns', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher');
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.totalQuestions).toBe(5);
      expect(body.data.subject.byType).toEqual({ mcq: 3, true_false: 1, open: 1 });

      const bySubject = body.data.bySubject;
      expect(bySubject).toHaveLength(2);
      expect(bySubject.find((s) => s.subjectId === seedBankId)).toMatchObject({
        questionCount: 3,
        subjectName: expect.stringContaining('seed-bank-') as unknown,
      });
      expect(bySubject.find((s) => s.subjectId === extraBankId)).toMatchObject({
        subjectName: `seed-bank-extra-${suiteId}`,
        questionCount: 2,
      });
    });

    it('narrows only the type split when ?subjectId= is provided', async () => {
      mockUser(teacher.user);

      const req = createNextRequest(
        `http://localhost/api/v1/stats/teacher?subjectId=${extraBankId}`,
      );
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.subject.byType).toEqual({ true_false: 1, open: 1 });
      // Totals and the by-subject overview stay global.
      expect(body.data.totalQuestions).toBe(5);
      expect(body.data.bySubject).toHaveLength(2);
    });

    it('narrows the same split for an uppercase subject id', async () => {
      mockUser(teacher.user);

      const req = createNextRequest(
        `http://localhost/api/v1/stats/teacher?subjectId=${extraBankId.toUpperCase()}`,
      );
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.subject.byType).toEqual({ true_false: 1, open: 1 });
      // Totals and the by-subject overview stay global.
      expect(body.data.totalQuestions).toBe(5);
      expect(body.data.bySubject).toHaveLength(2);
    });

    it('returns the seeded bank split for a known subject id', async () => {
      mockUser(teacher.user);

      const req = createNextRequest(
        `http://localhost/api/v1/stats/teacher?subjectId=${seedBankId}`,
      );
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.subject.byType).toEqual({ mcq: 3 });
    });

    it('returns an empty type split for an unknown subject id', async () => {
      mockUser(teacher.user);

      const req = createNextRequest(
        'http://localhost/api/v1/stats/teacher?subjectId=00000000-0000-4000-8020-000000000099',
      );
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.subject.byType).toEqual({});
      expect(body.data.totalQuestions).toBe(5);
    });

    it('returns 422 for a non-UUID subject id', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher?subjectId=not-a-uuid');
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
      expect(body.error).toBe('UNPROCESSABLE_ENTITY');
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher');
      const response = await teacherGet(req);
      const body = await json<StatsErrorBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });

    // #189 / phase 2b-6: the persona gate is gone, the stats.read key decides.
    // An org member holds stats.read at `own`, so the teacher-stats family
    // answers 200 with the caller's OWN content only — the teacher's counts
    // must not leak. A role without the key at any scope is 403.
    it('answers a member with own-scoped data and 403s a role without stats.read (#189, 2b-6)', async () => {
      const orgCookie = { active_org_id: scopedTeacher.orgId! };

      mockUser(member);
      const plain = await teacherGet(
        createNextRequest('http://localhost/api/v1/stats/teacher', undefined, orgCookie),
      );
      expect(plain.status).toBe(200);
      const plainBody = await json<TeacherStatsBody>(plain);
      // Own content only: the seeded teacher owns 3+ questions, the member none.
      expect(plainBody.data.totalQuestions).toBe(0);

      const activity = await activityGet(
        createNextRequest(
          'http://localhost/api/v1/stats/teacher/activity?range=30d',
          undefined,
          orgCookie,
        ),
      );
      expect(activity.status).toBe(200);
      const flashcards = await flashcardTeacherStatsGet(
        createNextRequest('http://localhost/api/v1/flashcards/stats/teacher', undefined, orgCookie),
      );
      expect(flashcards.status).toBe(200);

      mockUser(noStats);
      for (const [label, get] of [
        ['stats/teacher', teacherGet],
        ['stats/teacher/activity', activityGet],
        ['flashcards/stats/teacher', flashcardTeacherStatsGet],
      ] as const) {
        const res = await get(
          createNextRequest(`http://localhost/api/v1/${label}`, undefined, orgCookie),
        );
        expect(res.status, `${label} without stats.read`).toBe(403);
      }
    });

    // Phase 5d: the activity read moved behind the paid `stats.insights`
    // entitlement while the descriptive teacher stats stayed free. A member
    // with `stats.read` but only the free personal plan splits 403 on the
    // diagnostic read and 200 on the descriptive one.
    it('403s the activity read on a launch-plan org while /stats/teacher stays 200 (5d)', async () => {
      const orgCookie = { active_org_id: scopedTeacher.orgId! };
      try {
        await setOrgPlan(scopedTeacher.orgId!, 'launch');

        mockUser(unentitled);
        const activity = await activityGet(
          createNextRequest(
            'http://localhost/api/v1/stats/teacher/activity?range=30d',
            undefined,
            orgCookie,
          ),
        );
        expect(activity.status).toBe(403);
        const activityBody = await json<StatsErrorBody>(activity);
        expect(activityBody).toEqual({ success: false, error: 'FORBIDDEN' });

        const plain = await teacherGet(
          createNextRequest('http://localhost/api/v1/stats/teacher', undefined, orgCookie),
        );
        expect(plain.status).toBe(200);
      } finally {
        await setOrgPlan(scopedTeacher.orgId!, 'hub');
      }
    });
  });

  describe('GET /api/v1/stats/student', () => {
    it('returns student stats', async () => {
      mockUser(student.user);

      const req = createNextRequest('http://localhost/api/v1/stats/student');
      const response = await studentGet(req);
      const body = await json<StudentStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.totalQuizzes).toBeDefined();
      expect(body.data.avgScore).toBeDefined();
      expect(body.data.bestScore).toBeDefined();
      expect(body.data.flashcardsPracticed).toBeDefined();
    });

    it('returns zero stats when no data exists', async () => {
      mockUser(student.user);

      const req = createNextRequest('http://localhost/api/v1/stats/student');
      const response = await studentGet(req);
      const body = await json<StudentStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.totalQuizzes).toBe(0);
      // Nothing gradable yet → no fabricated 0 % (#619).
      expect(body.data.avgScore).toBeNull();
      expect(body.data.bestScore).toBeNull();
      expect(body.data.attemptsOverTime).toEqual([]);
      expect(body.data.flashcardsPracticed).toBe(0);
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/stats/student');
      const response = await studentGet(req);
      const body = await json<StatsErrorBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });
  });

  // #619: a practice score is correct answers over the *closed* questions, so
  // `/app/stats` must agree with the review headline for the same attempt.
  // Rows are seeded directly (quiz-attempts seed style) to pin the denominator.
  describe('GET /api/v1/stats/student practice denominators (#619)', () => {
    let mixedStudent!: TestUserFixture;
    let openOnlyStudent!: TestUserFixture;
    let service!: ReturnType<typeof createTypedServiceClient>;

    /** One practice attempt whose linked questions are exactly `types`. */
    async function seedPracticeAttempt(
      user: TestUserFixture,
      types: Array<'mcq' | 'open'>,
      score: number,
      suffix: string,
    ) {
      const { data: bank, error: bankError } = await service
        .from('question_banks')
        .insert({
          created_by: user.id,
          name: `seed-bank-619-${suffix}`,
          visibility: 'personal',
        })
        .select('id')
        .single();
      if (bankError) throw new Error(`[setup] bank: ${bankError.message}`);

      const { data: questions, error: questionsError } = await service
        .from('questions')
        .insert(
          types.map((type, index) => ({
            bank_id: bank.id,
            created_by: user.id,
            type,
            content: `seed-question-619-${suffix}-${index}`,
          })),
        )
        .select('id');
      if (questionsError) {
        throw new Error(`[setup] questions: ${questionsError.message}`);
      }

      const now = Date.now();
      const { data: attempt, error: attemptError } = await service
        .from('quiz_attempts')
        .insert({
          user_id: user.id,
          score,
          total_questions: types.length,
          config: { title: `seed-quiz-619-${suffix}` },
          started_at: new Date(now - 60 * 60 * 1000).toISOString(),
          completed_at: new Date(now - 59 * 60 * 1000).toISOString(),
        })
        .select('id')
        .single();
      if (attemptError) throw new Error(`[setup] attempt: ${attemptError.message}`);

      const { error: linkError } = await service.from('quiz_attempt_questions').insert(
        questions.map((question, index) => ({
          attempt_id: attempt.id,
          question_id: question.id,
          order_index: index,
        })),
      );
      if (linkError) throw new Error(`[setup] attempt questions: ${linkError.message}`);

      return attempt.id;
    }

    beforeAll(async () => {
      service = createTypedServiceClient();
      mixedStudent = await createTestUser({ role: 'student' });
      openOnlyStudent = await createTestUser({ role: 'student' });

      // 2 closed + 1 open, both closed answered correctly: the review headline
      // is „Poprawnie: 2 z 2 pytań zamkniętych”, so stats must not say 67 %.
      await seedPracticeAttempt(mixedStudent, ['mcq', 'mcq', 'open'], 2, `mixed-${suiteId}`);
      // All-open: nothing can ever be auto-graded.
      await seedPracticeAttempt(openOnlyStudent, ['open'], 0, `open-${suiteId}`);
    });

    afterAll(async () => {
      for (const user of [mixedStudent, openOnlyStudent]) {
        await cleanupQuizAttempts(user.id);
        await cleanupQuestions(user.id, 'seed-question-619-');
        await service
          .from('question_banks')
          .delete()
          .eq('created_by', user.id)
          .ilike('name', 'seed-bank-619-%');
      }
    });

    it('scores a mixed practice attempt over its closed questions only', async () => {
      mockUser(mixedStudent);

      const response = await studentGet(createNextRequest('http://localhost/api/v1/stats/student'));
      const body = await json<StudentStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.totalQuizzes).toBe(1);
      expect(body.data.avgScore).toBe(100);
      expect(body.data.bestScore).toBe(100);
      expect(body.data.attemptsOverTime).toHaveLength(1);
      expect(body.data.attemptsOverTime[0]).toMatchObject({
        score: 2,
        total: 2,
        percentage: 100,
      });
    });

    it('reports no score at all for an all-open practice attempt', async () => {
      mockUser(openOnlyStudent);

      const response = await studentGet(createNextRequest('http://localhost/api/v1/stats/student'));
      const body = await json<StudentStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.totalQuizzes).toBe(1);
      expect(body.data.avgScore).toBeNull();
      expect(body.data.bestScore).toBeNull();
      expect(body.data.attemptsOverTime).toEqual([]);
    });
  });

  // Regression for #205: the endpoint used to aggregate every quiz_attempts
  // row in the deployment instead of the active org's students, leaking
  // another org's — or an org-less user's — activity into a teacher's
  // "Próby testów" card. RLS ("Own or same-org quiz attempts") is only a
  // same-org floor, so the service-level `user_id` scope stays required.
  describe('GET /api/v1/stats/teacher/quizzes', () => {
    it('aggregates the active org students with completion = completed / started', async () => {
      mockUser(scopedTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher/quizzes', undefined, {
        active_org_id: scopedTeacher.orgId!,
      });
      const response = await quizzesGet(req);
      const body = await json<QuizStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data).toHaveLength(2);
      const titled = body.data.find((row) => row.title === inOrgTitle);
      // One completed (8/10) plus one started-but-unfinished attempt: the
      // unfinished one only enters the attempts denominator (#212).
      expect(titled).toMatchObject({ totalAttempts: 2, avgScore: 80, avgCompletionRate: 50 });
      // The assignment attempt is normalised to its own scale (6/8 = 75 %) and
      // named after the quiz behind the assignment, not „Untitled Quiz” (#207).
      const assignmentRow = body.data.find((row) => row.title === quizName);
      expect(assignmentRow).toMatchObject({
        totalAttempts: 1,
        avgScore: 75,
        avgCompletionRate: 100,
      });
      expect(body.data.some((row) => row.title === null)).toBe(false);
      expect(body.data.some((row) => row.title === `seed-quizstats-assignment-${suiteId}`)).toBe(
        false,
      );
      expect(body.data.some((row) => row.title === outsiderTitle)).toBe(false);
    });

    it('returns no stats without an active organization (no global fallback)', async () => {
      mockUser(scopedTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher/quizzes');
      const response = await quizzesGet(req);
      const body = await json<QuizStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data).toEqual([]);
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher/quizzes');
      const response = await quizzesGet(req);
      const body = await json<StatsErrorBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });

    it('answers an own-scope caller with an empty list and 403s a role without stats.read (2b-6)', async () => {
      // `student` has no org membership, so the cookie org is not verified and
      // the personal set resolves stats.read at `own`: the answer is 200
      // with an empty list (no active org → no class to report on), never the
      // teacher's aggregates.
      mockUser(student.user);
      const orgCookie = { active_org_id: scopedTeacher.orgId! };

      const req = createNextRequest(
        'http://localhost/api/v1/stats/teacher/quizzes',
        undefined,
        orgCookie,
      );
      const response = await quizzesGet(req);
      const body = await json<QuizStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data).toEqual([]);

      mockUser(noStats);
      const refused = await quizzesGet(
        createNextRequest('http://localhost/api/v1/stats/teacher/quizzes', undefined, orgCookie),
      );
      expect(refused.status).toBe(403);
    });
  });

  // Regression for #204 (EDU-ST-02): „Problematyczne pytania” read
  // `subject.problematicQuestions`, which `GET /api/v1/stats/teacher` never
  // produced — the card always showed its empty state.
  describe('GET /api/v1/stats/teacher — problematic questions (#204)', () => {
    let pqTeacher!: BeforeResult;
    let pqOtherTeacher!: TestUserFixture;
    let pqMember!: TestUserFixture;
    let pqOutsider!: TestUserFixture;
    let pqBankId!: string;
    let pqForeignBankId!: string;
    let problematicId!: string;
    let healthyId!: string;
    let multiId!: string;
    let openId!: string;
    let foreignId!: string;

    beforeAll(async () => {
      pqTeacher = await before({ role: 'educator', org: `problematic-org-${suiteId}` });
      const orgId = pqTeacher.orgId;
      if (!orgId) throw new Error('[setup] org not created');

      const service = createTypedServiceClient();
      pqMember = await createTestUser({ role: 'student' });
      pqOutsider = await createTestUser({ role: 'student' });
      pqOtherTeacher = await createTestUser({ role: 'educator' });

      const { data: roles } = await service
        .from('org_roles')
        .select('id, name')
        .eq('organization_id', orgId);
      const memberRole = roles?.find((r) => r.name === 'member');
      const teacherRole = roles?.find((r) => r.name === 'teacher');
      if (!memberRole || !teacherRole) throw new Error('[setup] org roles not found');

      const { error: membershipError } = await service.from('org_members').insert([
        { organization_id: orgId, user_id: pqMember.id, org_role_id: memberRole.id },
        { organization_id: orgId, user_id: pqOtherTeacher.id, org_role_id: teacherRole.id },
      ]);
      if (membershipError) {
        throw new Error(`[setup] org membership failed: ${membershipError.message}`);
      }

      const { data: bank, error: bankError } = await service
        .from('question_banks')
        .insert({
          created_by: pqTeacher.user.id,
          organization_id: orgId,
          name: `seed-bank-problematic-${suiteId}`,
          visibility: 'group',
        })
        .select('id')
        .single();
      if (bankError) throw new Error(`[setup] bank insert failed: ${bankError.message}`);
      pqBankId = bank.id;

      const { data: foreignBank, error: foreignBankError } = await service
        .from('question_banks')
        .insert({
          created_by: pqOtherTeacher.id,
          organization_id: orgId,
          name: `seed-bank-foreign-${suiteId}`,
          visibility: 'group',
        })
        .select('id')
        .single();
      if (foreignBankError) {
        throw new Error(`[setup] foreign bank insert failed: ${foreignBankError.message}`);
      }
      pqForeignBankId = foreignBank.id;

      const { data: questions, error: questionsError } = await service
        .from('questions')
        .insert([
          {
            bank_id: pqBankId,
            created_by: pqTeacher.user.id,
            organization_id: orgId,
            type: 'mcq',
            content: `seed-problematic-${suiteId}`,
          },
          {
            bank_id: pqBankId,
            created_by: pqTeacher.user.id,
            organization_id: orgId,
            type: 'mcq',
            content: `seed-healthy-${suiteId}`,
          },
          {
            bank_id: pqBankId,
            created_by: pqTeacher.user.id,
            organization_id: orgId,
            type: 'multi_select',
            content: `seed-multi-${suiteId}`,
          },
          {
            bank_id: pqBankId,
            created_by: pqTeacher.user.id,
            organization_id: orgId,
            type: 'open',
            content: `seed-open-${suiteId}`,
          },
          {
            bank_id: pqForeignBankId,
            created_by: pqOtherTeacher.id,
            organization_id: orgId,
            type: 'mcq',
            content: `seed-foreign-${suiteId}`,
          },
        ])
        .select('id, content');
      if (questionsError) {
        throw new Error(`[setup] questions insert failed: ${questionsError.message}`);
      }
      const questionId = (content: string) => {
        const row = questions.find((q) => q.content === content);
        if (!row) throw new Error(`[setup] question ${content} not found`);
        return row.id;
      };
      problematicId = questionId(`seed-problematic-${suiteId}`);
      healthyId = questionId(`seed-healthy-${suiteId}`);
      multiId = questionId(`seed-multi-${suiteId}`);
      openId = questionId(`seed-open-${suiteId}`);
      foreignId = questionId(`seed-foreign-${suiteId}`);

      const now = Date.now();
      const { data: memberAttempts, error: attemptsError } = await service
        .from('quiz_attempts')
        .insert(
          Array.from({ length: 5 }, (_, i) => ({
            user_id: pqMember.id,
            total_questions: 4,
            config: { title: `seed-problematic-attempt-${suiteId}` },
            started_at: new Date(now - (i + 1) * 60_000).toISOString(),
            completed_at: new Date(now - (i + 1) * 60_000 + 30_000).toISOString(),
          })),
        )
        .select('id, started_at');
      if (attemptsError) {
        throw new Error(`[setup] attempts insert failed: ${attemptsError.message}`);
      }
      // Worst-first within the fixture: the first two attempts answer correctly.
      const attemptIds = [...memberAttempts]
        .toSorted((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''))
        .map((a) => a.id);

      const { data: extraAttempts, error: extraAttemptsError } = await service
        .from('quiz_attempts')
        .insert([
          {
            // Not an org learner — must not enter the denominator.
            user_id: pqOutsider.id,
            total_questions: 4,
            config: { title: `seed-outsider-attempt-${suiteId}` },
            started_at: new Date(now - 60_000).toISOString(),
            completed_at: new Date(now - 30_000).toISOString(),
          },
          {
            // The teacher's own practice attempt — also excluded.
            user_id: pqTeacher.user.id,
            total_questions: 4,
            config: { title: `seed-teacher-attempt-${suiteId}` },
            started_at: new Date(now - 60_000).toISOString(),
            completed_at: new Date(now - 30_000).toISOString(),
          },
          {
            // Unfinished — answers must not be counted.
            user_id: pqMember.id,
            total_questions: 4,
            config: { title: `seed-problematic-attempt-${suiteId}` },
            started_at: new Date(now - 60_000).toISOString(),
            completed_at: null,
          },
        ])
        .select('id, user_id');
      if (extraAttemptsError) {
        throw new Error(`[setup] extra attempts insert failed: ${extraAttemptsError.message}`);
      }
      const outsiderAttemptId = extraAttempts.find((a) => a.user_id === pqOutsider.id)?.id;
      const teacherAttemptId = extraAttempts.find((a) => a.user_id === pqTeacher.user.id)?.id;
      const unfinishedAttemptId = extraAttempts.find((a) => a.user_id === pqMember.id)?.id;

      const answers: Array<{
        attempt_id: string;
        question_id: string;
        is_correct: boolean;
      }> = [];
      attemptIds.forEach((attemptId, index) => {
        answers.push({
          attempt_id: attemptId,
          question_id: problematicId,
          is_correct: index < 2, // 2/5 = 40 %
        });
        answers.push({
          attempt_id: attemptId,
          question_id: healthyId,
          is_correct: index < 3, // 3/5 = 60 % → not problematic
        });
        // One row per question per attempt is the storage contract
        // (#1065/#1066), so a multi_select answer is one row here too.
        answers.push({
          attempt_id: attemptId,
          question_id: multiId,
          is_correct: index < 2,
        });
        answers.push({
          attempt_id: attemptId,
          question_id: openId,
          is_correct: false, // ungraded free text → excluded
        });
      });
      if (outsiderAttemptId) {
        answers.push({
          attempt_id: outsiderAttemptId,
          question_id: problematicId,
          is_correct: true,
        });
      }
      if (teacherAttemptId) {
        answers.push({
          attempt_id: teacherAttemptId,
          question_id: problematicId,
          is_correct: true,
        });
      }
      if (unfinishedAttemptId) {
        answers.push({
          attempt_id: unfinishedAttemptId,
          question_id: problematicId,
          is_correct: true,
        });
      }

      const { error: answersError } = await service.from('student_answers').insert(answers);
      if (answersError) {
        throw new Error(`[setup] student answers insert failed: ${answersError.message}`);
      }
    });

    afterAll(async () => {
      await cleanupQuizAttempts(pqMember.id);
      await cleanupQuizAttempts(pqOutsider.id);
      await cleanupQuizAttempts(pqTeacher.user.id);
      await cleanupQuestions(pqTeacher.user.id);
      await cleanupQuestions(pqOtherTeacher.id);
      if (pqTeacher.orgId) await cleanupOrganizationDeep(pqTeacher.orgId);
    });

    it('lists the 40 % question and keeps healthy, open and foreign ones out', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher', undefined, {
        active_org_id: pqTeacher.orgId!,
      });
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);

      const problematic = body.data.subject.problematicQuestions;
      const reported = problematic.find((q) => q.id === problematicId);
      expect(reported).toBeDefined();
      expect(reported?.correctRate).toBeCloseTo(0.4, 4);
      // 5 completed learner attempts; the teacher's own, the outsider's and
      // the unfinished attempt must not inflate the denominator.
      expect(reported?.totalAnswers).toBe(5);

      expect(problematic.some((q) => q.id === healthyId)).toBe(false);
      expect(problematic.some((q) => q.id === openId)).toBe(false);
      expect(problematic.some((q) => q.id === foreignId)).toBe(false);

      // byType covers the same scoped questions, so the count cards agree.
      expect(body.data.totalQuestions).toBe(4);
      expect(body.data.subject.byType).toEqual({ mcq: 2, multi_select: 1, open: 1 });
    });

    it('counts one answer per attempt for a multi_select question', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher', undefined, {
        active_org_id: pqTeacher.orgId!,
      });
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      const multi = body.data.subject.problematicQuestions.find((q) => q.id === multiId);
      expect(multi).toBeDefined();
      // 5 attempts, one answer each, 2 of them correct.
      expect(multi?.totalAnswers).toBe(5);
      expect(multi?.correctRate).toBeCloseTo(0.4, 4);
    });

    it('names the bank of each question, so an alert can link to it (#654)', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher', undefined, {
        active_org_id: pqTeacher.orgId!,
      });
      const body = await json<TeacherStatsBody>(await teacherGet(req));

      const reported = body.data.subject.problematicQuestions.find((q) => q.id === problematicId);
      expect(reported?.bankId).toBe(pqBankId);
    });

    it('drops a deleted question, whose alert would lead nowhere (#654)', async () => {
      mockUser(pqTeacher.user);
      const service = createTypedServiceClient();
      const setStatus = async (status: 'open' | 'deleted') => {
        const { error } = await service.from('questions').update({ status }).eq('id', multiId);
        if (error) throw new Error(`[setup] status update failed: ${error.message}`);
      };
      const listedIds = async () => {
        const req = createNextRequest('http://localhost/api/v1/stats/teacher', undefined, {
          active_org_id: pqTeacher.orgId!,
        });
        const body = await json<TeacherStatsBody>(await teacherGet(req));
        return body.data.subject.problematicQuestions.map((q) => q.id);
      };

      expect(await listedIds()).toContain(multiId);
      await setStatus('deleted');
      try {
        const ids = await listedIds();
        expect(ids).not.toContain(multiId);
        expect(ids).toContain(problematicId);
      } finally {
        await setStatus('open');
      }
    });

    it('sorts worst-first', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher', undefined, {
        active_org_id: pqTeacher.orgId!,
      });
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      const rates = body.data.subject.problematicQuestions.map((q) => q.correctRate);
      expect(rates).toEqual([...rates].toSorted((a, b) => a - b));
    });

    it('narrows the list to the ?subjectId= bank', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest(
        `http://localhost/api/v1/stats/teacher?subjectId=${pqForeignBankId}`,
        undefined,
        { active_org_id: pqTeacher.orgId! },
      );
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.subject.problematicQuestions).toEqual([]);
    });

    // #1710: a NULL organization is the personal scope, not "every org of the
    // caller". This teacher's content all belongs to the org, so the personal
    // answer is empty and names no org question.
    it('answers the personal scope without an active organization', async () => {
      mockUser(pqTeacher.user);

      const req = createNextRequest('http://localhost/api/v1/stats/teacher');
      const response = await teacherGet(req);
      const body = await json<TeacherStatsBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.totalQuestions).toBe(0);
      expect(body.data.bySubject).toEqual([]);
      expect(body.data.subject.problematicQuestions).toEqual([]);
    });
  });
});
