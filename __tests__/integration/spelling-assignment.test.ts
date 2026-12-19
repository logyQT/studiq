import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixtureExplanation } from '#test/helpers/question-text';
import { asJson, json } from '#test/helpers/json';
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
  signInClient,
} from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  requiredAt,
} from '#test/integration/test-utils';
import { readQuestionKeys } from '@studiq/server/lib/question-keys';
import { GET as reviewGet } from '@/app/(backend)/api/v1/assignments/[id]/review/route';
import { POST as assignmentStart } from '@/app/(backend)/api/v1/assignments/[id]/start/route';
import { GET as questionGet } from '@/app/(backend)/api/v1/questions/[id]/route';
import { POST as createBankPost } from '@/app/(backend)/api/v1/questions/banks/route';
import { POST as createQuestionPost } from '@/app/(backend)/api/v1/questions/route';
import { POST as attemptSubmit } from '@/app/(backend)/api/v1/quiz/[attemptId]/route';
import { POST as closePost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/close/route';
import { POST as addQuestionsPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/questions/route';
import { POST as publishPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/publish/route';
import { GET as studentAnswersGet } from '@/app/(backend)/api/v1/teacher/assignments/[id]/results/[studentId]/route';
import { PUT as targetsPut } from '@/app/(backend)/api/v1/teacher/assignments/[id]/targets/route';
import { POST as createAssignmentPost } from '@/app/(backend)/api/v1/teacher/assignments/route';

// R1-1/R1-6/R1-13: spelling items in an assignment exercise the protected surface, the take
// redaction on start and continue, and the post-close review and grading payload.

interface IdEnvelope {
  data: { id: string };
}

interface QuestionEnvelope {
  data: {
    question_answers: Array<{ id: string; content: string; is_correct?: boolean }>;
  };
}

interface StartEnvelope {
  data: {
    id: string;
    questions: Array<{ id: string; question_answers: unknown[] }>;
  };
}

interface ReviewEnvelope {
  data: {
    items: Array<{
      itemId: string;
      type: string;
      textAnswer: string | null;
      options: Array<{ content: string; isCorrect: boolean }>;
    }>;
  };
}

interface GradingEnvelope {
  data: {
    quiz_attempt_questions: Array<{
      question_id: string;
      question: {
        type: string;
        question_answers: Array<{ content: string; is_correct: boolean }>;
      };
    }>;
    quiz_answers: Array<{
      question_id: string;
      text_answer: string | null;
      is_correct: boolean;
    }>;
  };
}

function FUTURE(): string {
  return new Date(Date.now() + 2 * 86_400_000).toISOString();
}

describe('Spelling key boundary and assignment flow (R1-1/R1-6/R1-13)', () => {
  const service = createServiceClient();

  let teacher!: BeforeResult;
  let student!: BeforeResult;
  let orgId!: string;
  let groupId!: string;
  let bankId!: string;
  let spellingId!: string;
  let visibleSpellingId!: string;
  let mcqId!: string;
  let mcqCorrectOptionId!: string;
  let assignmentId!: string;
  let attemptId!: string;

  const cookie = () => ({ active_org_id: orgId });

  beforeAll(async () => {
    teacher = await before({ role: 'educator', org: true, groups: 1 });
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

    mockUser(teacher.user);
    const bank = await createBankPost(
      createNextRequest(
        'http://localhost/api/v1/questions/banks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: `spelling-boundary-bank-${Date.now()}`,
            visibility: 'group',
          }),
        },
        cookie(),
      ),
    );
    expect(bank.status, await bank.clone().text()).toBe(201);
    bankId = (await json<IdEnvelope>(bank)).data.id;

    const spellingRes = await createQuestionPost(
      createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId,
            type: 'spelling',
            content: 'dom',
            explanation: 'house is the English word for dom.',
            answers: [
              { content: 'house', isCorrect: true, orderIndex: 0 },
              { content: 'home', isCorrect: true, orderIndex: 1 },
            ],
          }),
        },
        cookie(),
      ),
    );
    expect(spellingRes.status, await spellingRes.clone().text()).toBe(201);
    spellingId = (await json<IdEnvelope>(spellingRes)).data.id;

    const visibleSpellingRes = await createQuestionPost(
      createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId,
            type: 'spelling',
            content: 'kot',
            answers: [
              { content: 'cat', isCorrect: true, orderIndex: 0 },
              { content: 'kat', isCorrect: true, orderIndex: 1 },
            ],
          }),
        },
        cookie(),
      ),
    );
    expect(visibleSpellingRes.status, await visibleSpellingRes.clone().text()).toBe(201);
    visibleSpellingId = (await json<IdEnvelope>(visibleSpellingRes)).data.id;

    const mcqRes = await createQuestionPost(
      createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId,
            type: 'mcq',
            content: 'Stolica Polski?',
            explanation: fixtureExplanation('stolica'),
            answers: [
              { content: 'Warszawa', isCorrect: true, orderIndex: 0 },
              { content: 'Kraków', isCorrect: false, orderIndex: 1 },
            ],
          }),
        },
        cookie(),
      ),
    );
    expect(mcqRes.status, await mcqRes.clone().text()).toBe(201);
    mcqId = (await json<IdEnvelope>(mcqRes)).data.id;
    mcqCorrectOptionId = requiredAt(
      (await readQuestionKeys([mcqId])).get(mcqId)?.correctOptionIds ?? [],
      0,
      'the correct mcq option',
    );

    const created = await createAssignmentPost(
      createNextRequest(
        'http://localhost/api/v1/teacher/assignments',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `spelling-assignment-${Date.now()}`,
            deadline: FUTURE(),
            showResults: true,
          }),
        },
        cookie(),
      ),
    );
    expect(created.status, await created.clone().text()).toBe(201);
    assignmentId = (await json<IdEnvelope>(created)).data.id;

    const added = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/questions`,
      { id: assignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionIds: [spellingId, mcqId] }),
      },
      cookie(),
    );
    expect((await addQuestionsPost(added.request, { params: added.params })).status).toBe(200);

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
        body: JSON.stringify({ deadline: FUTURE() }),
      },
      cookie(),
    );
    const publishedRes = await publishPost(published.request, { params: published.params });
    expect(publishedRes.status, await publishedRes.clone().text()).toBe(200);
  });

  afterAll(async () => {
    await cleanupQuizAttempts(student.user.id);
    await cleanupTeacherAssignments(teacher.user.id);
    await cleanupQuestions(teacher.user.id, 'seed-question-');
    if (bankId) await service.from('question_banks').delete().eq('id', bankId);
    await cleanupOrganizationDeep(orgId);
    for (const id of [teacher.user.id, student.user.id]) {
      await service.auth.admin.deleteUser(id);
    }
  });

  it('keeps accepted spellings off the client-readable option surface while the key reader serves them', async () => {
    const studentSession = await signInClient(student.user);
    const direct = await studentSession
      .from('question_options')
      .select('content')
      .eq('question_id', visibleSpellingId);
    expect(direct.error).toBeNull();
    expect(direct.data?.map((row) => row.content)).toEqual(['', '']);
    expect(JSON.stringify(direct.data)).not.toContain('cat');

    const hidden = await studentSession
      .from('question_options')
      .select('spelling_answer')
      .eq('question_id', visibleSpellingId);
    expect(hidden.error?.code).toBe('42501');

    mockUser(teacher.user);
    const fetched = createNextRequestWithParams(
      `http://localhost/api/v1/questions/${spellingId}`,
      { id: spellingId },
      {},
      cookie(),
    );
    const fetchedRes = await questionGet(fetched.request, { params: fetched.params });
    expect(fetchedRes.status, await fetchedRes.clone().text()).toBe(200);
    const body = await json<QuestionEnvelope>(fetchedRes);
    expect(body.data.question_answers.map((option) => option.content)).toEqual(['house', 'home']);

    const teacherSession = await signInClient(teacher.user);
    const snapshot = await teacherSession
      .from('assignment_questions')
      .select('snapshot')
      .eq('assignment_id', assignmentId);
    expect(snapshot.error).toBeNull();
    expect(JSON.stringify(snapshot.data)).not.toContain('house');
    expect(JSON.stringify(snapshot.data)).not.toContain('home');
  });

  it('redacts spelling options from the assignment start and continue payloads', async () => {
    mockUser(student.user);
    const start = createNextRequestWithParams(
      `http://localhost/api/v1/assignments/${assignmentId}/start`,
      { id: assignmentId },
      { method: 'POST' },
      cookie(),
    );
    const started = await assignmentStart(start.request, { params: start.params });
    expect(started.status, await started.clone().text()).toBe(200);
    const startedBody = await json<StartEnvelope>(started);
    attemptId = startedBody.data.id;
    expect(
      startedBody.data.questions.find((question) => question.id === spellingId)?.question_answers,
    ).toEqual([]);
    expect(
      startedBody.data.questions.find((question) => question.id === mcqId)?.question_answers,
    ).toHaveLength(2);

    const again = createNextRequestWithParams(
      `http://localhost/api/v1/assignments/${assignmentId}/start`,
      { id: assignmentId },
      { method: 'POST' },
      cookie(),
    );
    const continued = await assignmentStart(again.request, { params: again.params });
    expect(continued.status, await continued.clone().text()).toBe(200);
    const continuedBody = await json<StartEnvelope>(continued);
    expect(continuedBody.data.id).toBe(attemptId);
    expect(
      continuedBody.data.questions.find((question) => question.id === spellingId)?.question_answers,
    ).toEqual([]);
    expect(
      continuedBody.data.questions.find((question) => question.id === mcqId)?.question_answers,
    ).toHaveLength(2);
  });

  it('grades a case-insensitive spelling attempt and shows it in the review and grading data', async () => {
    mockUser(student.user);
    const submit = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}`,
      { attemptId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answers: [
            { questionId: spellingId, textAnswer: 'HOUSE' },
            { questionId: mcqId, selectedAnswerId: mcqCorrectOptionId },
          ],
        }),
      },
      cookie(),
    );
    const submitted = await attemptSubmit(submit.request, { params: submit.params });
    expect(submitted.status, await submitted.clone().text()).toBe(200);

    mockUser(teacher.user);
    const closed = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/close`,
      { id: assignmentId },
      { method: 'POST' },
      cookie(),
    );
    const closedRes = await closePost(closed.request, { params: closed.params });
    expect(closedRes.status, await closedRes.clone().text()).toBe(200);

    mockUser(student.user);
    const review = createNextRequestWithParams(
      `http://localhost/api/v1/assignments/${assignmentId}/review`,
      { id: assignmentId },
      {},
      cookie(),
    );
    const reviewRes = await reviewGet(review.request, { params: review.params });
    expect(reviewRes.status, await reviewRes.clone().text()).toBe(200);
    const reviewBody = await json<ReviewEnvelope>(reviewRes);
    const spellingItem = reviewBody.data.items.find((item) => item.itemId === spellingId);
    expect(spellingItem?.textAnswer).toBe('HOUSE');
    expect(spellingItem?.options.map((option) => option.content)).toEqual(['house', 'home']);
    expect(spellingItem?.options.every((option) => option.isCorrect)).toBe(true);

    mockUser(teacher.user);
    const grading = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/results/${attemptId}`,
      { id: assignmentId, studentId: attemptId },
      {},
      cookie(),
    );
    const gradingRes = await studentAnswersGet(grading.request, { params: grading.params });
    expect(gradingRes.status, await gradingRes.clone().text()).toBe(200);
    const gradingBody = await json<GradingEnvelope>(gradingRes);
    const gradedQuestion = gradingBody.data.quiz_attempt_questions.find(
      (question) => question.question_id === spellingId,
    );
    expect(gradedQuestion?.question.type).toBe('spelling');
    expect(gradedQuestion?.question.question_answers.map((option) => option.content)).toEqual([
      'house',
      'home',
    ]);
    const gradedAnswer = gradingBody.data.quiz_answers.find(
      (answer) => answer.question_id === spellingId,
    );
    expect(gradedAnswer?.text_answer).toBe('HOUSE');
    expect(gradedAnswer?.is_correct).toBe(true);
  });
});
