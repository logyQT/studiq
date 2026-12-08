import * as supabaseModule from '@studiq/server/lib/supabase/server';
import type { Database } from '@studiq/server/types/database';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  seedOrganization,
  seedOrgMembership,
  setOrgPlan,
} from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { POST as copyQuiz } from '@/app/(backend)/api/v1/teacher/quizzes/[id]/copy/route';
import { PUT as putQuiz } from '@/app/(backend)/api/v1/teacher/quizzes/[id]/route';

/**
 * ADR-0015 §7.1 + D-5e2 at API level: `QuizTeacherService` has ONE derivation of the access
 * failure, so the same matrix answers for every method — missing quiz → 404, quiz in a foreign
 * org → 404 (the request is scoped to the active org; tenant existence is not leaked), quiz in
 * the active org the caller's `quiz.update` scope does not reach → 403, allowed → 2xx. This file
 * pins all four rows through `PUT /api/v1/teacher/quizzes/[id]` with real signed-in sessions
 * (the same shape as `org-control-permission-api.test.ts`); the unit suite pins the same rows
 * for the read path (`getById`).
 *
 * The org plan is `hub`, which carries `quiz.templates` cumulatively since #1493; the
 * author's `teacher` role resolves the whole ceiling, and the personal `plus` plan adds
 * the portable `ai.chat`. The 403/404 rows
 * below are the permission derivation and not the entitlement gate that runs
 * first on writes.
 */

const PASSWORD = 'QuizMatrix1!';

interface Session {
  build: () => SupabaseClient<Database>;
}

async function signIn(email: string): Promise<Session> {
  const jar = new Map<string, string>();
  const build = () =>
    createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => [...jar].map(([name, value]) => ({ name, value })),
          setAll: (cookiesToSet) => {
            for (const { name, value } of cookiesToSet) jar.set(name, value);
          },
        },
      },
    );

  const { error } = await build().auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`[setup] signIn failed for ${email}: ${error.message}`);
  return { build };
}

async function putQuizAs(
  session: Session,
  orgId: string,
  quizId: string,
): Promise<{ status: number; body: unknown }> {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
  const request = createNextRequest(
    `http://localhost/api/v1/teacher/quizzes/${quizId}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed quiz' }),
    },
    { active_org_id: orgId },
  );
  const response = await putQuiz(request, { params: Promise.resolve({ id: quizId }) });
  return { status: response.status, body: await response.json() };
}

async function copyQuizAs(session: Session, orgId: string, quizId: string) {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
  const request = createNextRequest(
    `http://localhost/api/v1/teacher/quizzes/${quizId}/copy`,
    { method: 'POST' },
    { active_org_id: orgId },
  );
  const response = await copyQuiz(request, { params: Promise.resolve({ id: quizId }) });
  const body = await json<{ data?: { quiz: { id: string }; skippedCount: number } }>(response);
  return { status: response.status, data: body.data };
}

async function insertQuiz(
  service: ReturnType<typeof createTypedServiceClient>,
  organizationId: string,
  createdBy: string,
  name: string,
): Promise<string> {
  const { data, error } = await service
    .from('quizzes')
    .insert({ organization_id: organizationId, created_by: createdBy, name })
    .select('id')
    .single();
  if (error) throw new Error(`[setup] quiz ${name}: ${error.message}`);
  return data.id;
}

describe('quiz-teacher 403/404 matrix (ADR-0015 §7.1, D-5e2)', () => {
  const service = createTypedServiceClient();
  const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  let orgId: string;
  let foreignOrgId: string;
  let caller: TestUserFixture;
  let otherTeacher: TestUserFixture;
  let callerSession: Session;
  let ownQuizId: string;
  let otherQuizId: string;
  let foreignQuizId: string;

  beforeAll(async () => {
    const org = await seedOrganization(`quiz-matrix-${tag}`);
    orgId = org.org.id;
    // The organization ladder is cumulative since #1493; the author's `teacher`
    // role resolves the whole `hub` ceiling, so `quiz.templates` comes from the
    // org plan and the write's entitlement gate passes. The status below is the
    // permission derivation, not the plan gate.
    await setOrgPlan(orgId, 'hub');

    const foreignOrg = await seedOrganization(`quiz-matrix-foreign-${tag}`);
    foreignOrgId = foreignOrg.org.id;

    caller = await createTestUser({ role: 'educator', password: PASSWORD });
    otherTeacher = await createTestUser({ role: 'educator', password: PASSWORD });
    for (const user of [caller, otherTeacher]) {
      const { error } = await service
        .from('profiles')
        .update({ personal_plan_key: 'plus' })
        .eq('id', user.id);
      if (error) throw new Error(`[setup] personal plan: ${error.message}`);
    }
    await seedOrgMembership({
      organizationId: orgId,
      userId: caller.id,
      orgRoleId: org.teacherRoleId,
    });
    await seedOrgMembership({
      organizationId: orgId,
      userId: otherTeacher.id,
      orgRoleId: org.teacherRoleId,
    });
    callerSession = await signIn(caller.email);

    ownQuizId = await insertQuiz(service, orgId, caller.id, `matrix-own-${tag}`);
    otherQuizId = await insertQuiz(service, orgId, otherTeacher.id, `matrix-other-${tag}`);
    foreignQuizId = await insertQuiz(
      service,
      foreignOrgId,
      otherTeacher.id,
      `matrix-foreign-${tag}`,
    );
  });

  afterAll(async () => {
    if (orgId) await cleanupOrganizationDeep(orgId).catch(() => {});
    if (foreignOrgId) await cleanupOrganizationDeep(foreignOrgId).catch(() => {});
  });

  it('answers 404 for a missing quiz', async () => {
    const { status } = await putQuizAs(
      callerSession,
      orgId,
      '00000000-0000-4000-8000-0000000000d1',
    );
    expect(status).toBe(404);
  });

  it('answers 404 for a quiz in a foreign org (no tenant-existence leak)', async () => {
    const { status } = await putQuizAs(callerSession, orgId, foreignQuizId);
    expect(status).toBe(404);
  });

  it('answers 403 for a same-org quiz the own quiz.update scope does not reach', async () => {
    // The caller holds `quiz.update` at `own` (the system Teacher), so the controller gate passes
    // and the row-level derivation refuses: the quiz belongs to another author.
    const { status } = await putQuizAs(callerSession, orgId, otherQuizId);
    expect(status).toBe(403);
  });

  it('answers 2xx for the caller’s own quiz', async () => {
    const { status } = await putQuizAs(callerSession, orgId, ownQuizId);
    expect(status).toBe(200);
  });

  it('answers 404 for a copy of a quiz in a foreign org', async () => {
    const { status } = await copyQuizAs(callerSession, orgId, foreignQuizId);
    expect(status).toBe(404);
  });

  it('copies the open items and counts the retired one', async () => {
    const { data: bank, error: bankError } = await service
      .from('question_banks')
      .insert({ name: `copy-bank-${tag}`, created_by: caller.id, organization_id: orgId })
      .select('id')
      .single();
    if (bankError) throw new Error(`[setup] bank: ${bankError.message}`);
    const { data: questions, error } = await service
      .from('questions')
      .insert(
        (['open', 'retired'] as const).map((status) => ({
          type: 'open' as const,
          bank_id: bank.id,
          content: `copy-${status}-${tag}`,
          created_by: caller.id,
          organization_id: orgId,
          status,
        })),
      )
      .select('id, status');
    if (error) throw new Error(`[setup] questions: ${error.message}`);
    const { error: linkError } = await service.from('quiz_questions').insert(
      questions.map((question, index) => ({
        quiz_id: ownQuizId,
        question_id: question.id,
        order_index: index,
        points: 4,
      })),
    );
    if (linkError) throw new Error(`[setup] links: ${linkError.message}`);

    const { status, data } = await copyQuizAs(callerSession, orgId, ownQuizId);

    expect(status).toBe(201);
    expect(data?.skippedCount).toBe(1);
    const { data: copy } = await service
      .from('quizzes')
      .select('created_by, description, quiz_questions(question_id, points)')
      .eq('id', data?.quiz.id ?? '')
      .single();
    const open = questions.find((question) => question.status === 'open');
    expect(copy).toEqual({
      created_by: caller.id,
      description: null,
      quiz_questions: [{ question_id: open?.id, points: 4 }],
    });
  });

  it('leaves no quiz behind when an item insert fails', async () => {
    const name = `copy-atomic-${tag}`;
    const { error } = await callerSession.build().rpc('create_quiz_with_questions', {
      p_organization_id: orgId,
      p_name: name,
      p_description: '',
      p_questions: [
        { question_id: '00000000-0000-4000-8000-0000000000d2', order_index: 0, points: 1 },
      ],
    });

    expect(error).not.toBeNull();
    const { data } = await service.from('quizzes').select('id').eq('name', name);
    expect(data).toEqual([]);
  });
});
