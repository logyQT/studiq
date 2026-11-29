import { createClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { FIXTURE_MODEL_ANSWER } from '#test/helpers/question-text';
import { asJson, json } from '#test/helpers/json';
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
import { GET as attemptGet } from '@/app/(backend)/api/v1/quiz/[attemptId]/route';
import { PUT as saveDraftPut } from '@/app/(backend)/api/v1/quiz/[attemptId]/answers/route';
import { GET as attemptsGet } from '@/app/(backend)/api/v1/quiz/attempts/route';
import { POST as quizNew } from '@/app/(backend)/api/v1/quiz/new/route';
import { POST as assignmentStart } from '@/app/(backend)/api/v1/assignments/[id]/start/route';
import { POST as createAssignmentPost } from '@/app/(backend)/api/v1/teacher/assignments/route';
import { POST as addQuestionsPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/questions/route';
import { PUT as flagsPut } from '@/app/(backend)/api/v1/teacher/assignments/[id]/questions/[questionId]/flags/route';
import { POST as releasePost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/questions/[questionId]/release/route';
import { POST as closePost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/close/route';
import { POST as publishPost } from '@/app/(backend)/api/v1/teacher/assignments/[id]/publish/route';
import { PUT as targetsPut } from '@/app/(backend)/api/v1/teacher/assignments/[id]/targets/route';

// #1209: a published assessment seals an item by hiding its `questions` row from the learner
// (R1). A completed practice attempt keeps live items, so its review lost the row and served an
// empty question list with no explanation. The review now withholds the held items and reports
// the count and the close (R4) — the same notice the bank payload already carries.
//
// #1595/#1597: a running practice attempt lost the same rows with no notice, and both review paths
// kept the answer rows of the items they did not render. The running attempt now carries the same
// notice, and every answer map names only the rendered items.

interface AttemptPayload {
  id: string;
  score: number;
  total_questions: number;
  completed_at: string | null;
  questions: Array<{ id: string; type: string }>;
  answers: Record<string, { is_correct?: boolean; selected_answer_id?: string | null }>;
  heldCount?: number;
  heldUntil?: string | null;
  gradable_questions?: number;
}

interface AttemptListRow {
  id: string;
  gradable_questions: number;
}

interface QuestionOption {
  id: string;
  question_id: string;
}

const SEEDED_PASSWORD = 'Seed4Test!';

/** The next request runs as this user. */
function as(user: BeforeResult['user']): void {
  mockUser(user);
}

/**
 * The next request carries the user's JWT, so PostgREST applies RLS exactly as it does for a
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

/** The history badge's denominator for one attempt, read through the caller's own session. */
async function listedRow(user: BeforeResult['user'], attemptId: string): Promise<AttemptListRow> {
  await asRealSession(user);
  const response = await attemptsGet(createNextRequest('http://localhost/api/v1/quiz/attempts'));
  expect(response.status, await response.clone().text()).toBe(200);
  const row = (await json<{ data: AttemptListRow[] }>(response)).data.find(
    (attempt) => attempt.id === attemptId,
  );
  if (!row) throw new Error(`attempt ${attemptId} is not in the list`);
  return row;
}

describe('A sealed item leaves a practice review with a held notice (#1209)', () => {
  const service = createServiceClient();

  let teacher!: BeforeResult;
  let studentA!: BeforeResult;
  let studentB!: BeforeResult;
  let orgId!: string;
  let groupA!: string;
  let groupB!: string;
  let bankId!: string;
  /** The mixed bank that backs the partial attempt. */
  let mixedBankId!: string;
  let assignmentId!: string;
  let deadline!: string;

  /** One item in every attempt own set: the whole attempt is held after publish. */
  let allItem!: string;
  let allAttemptId!: string;
  let allScore!: number;
  /**
   * Three served items, two closed and one open: the bound closed item is held, so the denominator
   * still counts both served closed items and the one open item stays visible.
   */
  let partialIds!: string[];
  let partialHeldId!: string;
  let partialAttemptId!: string;
  let partialScore!: number;
  /** A class outside the target: the same bank is not sealed for it. */
  let outsideAttemptId!: string;
  /** Running attempts over the mixed bank, started before the seal (#1595). */
  let runningAttemptId!: string;
  let runningIds!: string[];
  /** The other closed item, answered in the draft and still visible after the seal. */
  let draftKeptId!: string;
  let runningSubmitAttemptId!: string;
  let runningSubmitIds!: string[];

  const cookie = () => ({ active_org_id: orgId });

  async function startPractice(
    questionCount: number,
    questionTypes: string[] = ['mcq'],
    bank: string = bankId,
  ): Promise<string> {
    const request = createNextRequest(
      'http://localhost/api/v1/quiz/new',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bankId: bank, questionTypes, questionCount }),
      },
      cookie(),
    );
    const response = await quizNew(request);
    expect(response.status, await response.clone().text()).toBe(201);
    return (await json<{ data: { id: string } }>(response)).data.id;
  }

  async function servedIds(attemptId: string): Promise<string[]> {
    const { data, error } = await service
      .from('quiz_attempt_questions')
      .select('question_id')
      .eq('attempt_id', attemptId);
    if (error) throw new Error(`served ids: ${error.message}`);
    return asJson<{ question_id: string | null }[]>(data).flatMap((row) =>
      row.question_id ? [row.question_id] : [],
    );
  }

  /** Answer entries for the given questions, ready for a submit or a draft save. */
  async function answerEntries(
    ids: string[],
  ): Promise<Array<{ questionId: string; selectedAnswerId?: string; textAnswer?: string }>> {
    const { data: servedRows, error: servedError } = await service
      .from('questions')
      .select('id, type')
      .in('id', ids);
    if (servedError) throw new Error(`question types: ${servedError.message}`);
    const typeOf = new Map(
      asJson<{ id: string; type: string }[]>(servedRows).map((row) => [row.id, row.type]),
    );

    const { data, error } = await service
      .from('question_options')
      .select('id, question_id')
      .in('question_id', ids);
    if (error) throw new Error(`options: ${error.message}`);

    const firstOption = new Map<string, string>();
    for (const option of asJson<QuestionOption[]>(data)) {
      if (!firstOption.has(option.question_id)) firstOption.set(option.question_id, option.id);
    }

    // An open item takes free text, not an option id: the schema refuses a null option.
    return ids.map((questionId) =>
      typeOf.get(questionId) === 'open'
        ? { questionId, textAnswer: 'Odpowiedź otwarta w teście.' }
        : { questionId, selectedAnswerId: firstOption.get(questionId) },
    );
  }

  /** Submit one answer per given question; which option is picked does not matter here. */
  async function submitAttempt(attemptId: string, ids: string[]): Promise<Response> {
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}`,
      { attemptId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: await answerEntries(ids) }),
      },
      cookie(),
    );
    return attemptPost(request, { params });
  }

  /** Submit every served question; the attempt completes. */
  async function completeAttempt(attemptId: string): Promise<void> {
    const response = await submitAttempt(attemptId, await servedIds(attemptId));
    expect(response.status, await response.clone().text()).toBe(200);
  }

  /** The autosaved draft the take page sends on every change. */
  async function saveDraft(attemptId: string, ids: string[]): Promise<void> {
    as(studentA.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}/answers`,
      { attemptId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId, answers: await answerEntries(ids) }),
      },
      cookie(),
    );
    const response = await saveDraftPut(request, { params });
    expect(response.status, await response.clone().text()).toBe(200);
  }

  async function review(user: BeforeResult['user'], attemptId: string): Promise<AttemptPayload> {
    await asRealSession(user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}`,
      { attemptId },
      {},
      cookie(),
    );
    const response = await attemptGet(request, { params });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await json<{ data: AttemptPayload }>(response)).data;
  }

  async function storedScore(attemptId: string): Promise<number> {
    const { data, error } = await service
      .from('quiz_attempts')
      .select('score')
      .eq('id', attemptId)
      .single();
    if (error) throw new Error(`score: ${error.message}`);
    return asJson<{ score: number }>(data).score;
  }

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

    const { error: optionError } = await service.from('question_options').insert([
      { question_id: item.id, content: `${content}-correct`, is_correct: true, order_index: 0 },
      {
        question_id: item.id,
        content: `${content}-distractor`,
        is_correct: false,
        order_index: 1,
      },
    ]);
    if (optionError) throw new Error(`options: ${optionError.message}`);
    return asJson<{ id: string }>(item).id;
  }

  /** Holds an item's key back from the cohort review (R10); the run must be live. */
  async function hold(questionId: string, assignment = assignmentId): Promise<Response> {
    as(teacher.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignment}/questions/${questionId}/flags`,
      { id: assignment, questionId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ withheld: true }),
      },
      cookie(),
    );
    return flagsPut(request, { params });
  }

  async function release(questionId: string): Promise<Response> {
    as(teacher.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/questions/${questionId}/release`,
      { id: assignmentId, questionId },
      { method: 'POST' },
      cookie(),
    );
    return releasePost(request, { params });
  }

  /** Starts (or resumes) an assignment attempt as the student and returns its id. */
  async function startAssignment(id: string): Promise<string> {
    as(studentA.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/assignments/${id}/start`,
      { id },
      { method: 'POST' },
      cookie(),
    );
    const response = await assignmentStart(request, { params });
    expect(response.status, await response.clone().text()).toBe(200);
    return (await json<{ data: { id: string } }>(response)).data.id;
  }

  /** Ends a run now: its review unlocks and its withheld items stay absent (R10). */
  async function closeAssignment(id: string): Promise<void> {
    as(teacher.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${id}/close`,
      { id },
      { method: 'POST' },
      cookie(),
    );
    const response = await closePost(request, { params });
    expect(response.status, await response.clone().text()).toBe(200);
  }

  beforeAll(async () => {
    teacher = await before({ role: 'educator', org: true, groups: 1, questions: 4 });
    studentA = await before({ role: 'student' });
    studentB = await before({ role: 'student' });
    if (!teacher.orgId) throw new Error('the teacher fixture has no organisation');
    orgId = teacher.orgId;
    groupA = requiredAt(teacher.groups, 0, 'the seeded group');

    const { data: memberRole } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    const memberRoleId = asJson<{ id: string }>(memberRole).id;

    const { data: group, error: groupError } = await service
      .from('groups')
      .insert({ organization_id: orgId, name: `seal-review-class-${Date.now()}` })
      .select('id')
      .single();
    if (groupError) throw new Error(`group: ${groupError.message}`);
    groupB = asJson<{ id: string }>(group).id;

    for (const [student, memberGroup] of [
      [studentA, groupA],
      [studentB, groupB],
    ] as const) {
      await seedOrgMembership({
        organizationId: orgId,
        userId: student.user.id,
        orgRoleId: memberRoleId,
      });
      await seedGroupMembership({ groupId: memberGroup, userId: student.user.id, role: 'member' });
    }

    const anyQuestion = requiredAt(teacher.created.questions, 0, 'the seeded question');
    const { data: bankRow } = await service
      .from('questions')
      .select('bank_id')
      .eq('id', anyQuestion)
      .single();
    bankId = asJson<{ bank_id: string }>(bankRow).bank_id;

    await service.from('bank_groups').insert([
      { bank_id: bankId, group_id: groupA },
      { bank_id: bankId, group_id: groupB },
    ]);

    // The partial attempt must serve both closed and open items, so the review's denominator and
    // its open count are two different numbers. A dedicated bank makes the draw exact: three items
    // and a count of three serve all of them.
    const { data: mixedBank, error: mixedBankError } = await service
      .from('question_banks')
      .insert({
        organization_id: orgId,
        created_by: teacher.user.id,
        name: `seal-review-mixed-${Date.now()}`,
        visibility: 'group',
      })
      .select('id')
      .single();
    if (mixedBankError) throw new Error(`mixed bank: ${mixedBankError.message}`);
    mixedBankId = asJson<{ id: string }>(mixedBank).id;
    await service.from('bank_groups').insert([
      { bank_id: mixedBankId, group_id: groupA },
      { bank_id: mixedBankId, group_id: groupB },
    ]);
    const mixedClosed = [
      await insertItem(mixedBankId, 'mcq', `seal-review-closed-a-${Date.now()}`),
      await insertItem(mixedBankId, 'mcq', `seal-review-closed-b-${Date.now()}`),
    ];
    const mixedOpen = await insertItem(mixedBankId, 'open', `seal-review-open-${Date.now()}`);

    // Both attempts exist before the seal: a practice draw never serves a sealed item (R2).
    as(studentA.user);
    allAttemptId = await startPractice(1);
    partialAttemptId = await startPractice(3, ['mcq', 'open'], mixedBankId);
    await completeAttempt(allAttemptId);
    await completeAttempt(partialAttemptId);
    allItem = requiredAt(await servedIds(allAttemptId), 0, 'the all-held attempt item');
    partialIds = await servedIds(partialAttemptId);
    expect(partialIds.toSorted(), 'the mixed draw serves its three items').toEqual(
      [...mixedClosed, mixedOpen].toSorted(),
    );
    partialHeldId = requiredAt(mixedClosed, 0, 'a served closed item');
    allScore = await storedScore(allAttemptId);
    partialScore = await storedScore(partialAttemptId);

    // Two running attempts over the same draw, with a draft answer on the item the seal will hold:
    // one proves the running payload and its draft filter, the other is completed while held.
    as(studentA.user);
    runningAttemptId = await startPractice(3, ['mcq', 'open'], mixedBankId);
    runningSubmitAttemptId = await startPractice(3, ['mcq', 'open'], mixedBankId);
    runningIds = await servedIds(runningAttemptId);
    runningSubmitIds = await servedIds(runningSubmitAttemptId);
    expect(runningIds.toSorted(), 'the running draw serves its three items').toEqual(
      [...mixedClosed, mixedOpen].toSorted(),
    );
    draftKeptId = requiredAt(mixedClosed, 1, 'the closed item the seal keeps');
    await saveDraft(runningAttemptId, mixedClosed);

    // Bind the all-held item and one closed partial item: the partial attempt has exactly one held
    // item and keeps one closed and one open item in view.
    const boundIds = [allItem, partialHeldId];

    deadline = FUTURE();
    as(teacher.user);
    const createRequest = createNextRequest(
      'http://localhost/api/v1/teacher/assignments',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: `seal-review-${Date.now()}`, deadline }),
      },
      cookie(),
    );
    const createdResponse = await createAssignmentPost(createRequest);
    expect(createdResponse.status, await createdResponse.clone().text()).toBe(201);
    assignmentId = (await json<{ data: { id: string } }>(createdResponse)).data.id;

    const addQuestion = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/questions`,
      { id: assignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionIds: boundIds }),
      },
      cookie(),
    );
    expect(
      (await addQuestionsPost(addQuestion.request, { params: addQuestion.params })).status,
    ).toBe(200);

    const targets = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/targets`,
      { id: assignmentId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupIds: [groupA] }),
      },
      cookie(),
    );
    expect((await targetsPut(targets.request, { params: targets.params })).status).toBe(200);

    const publish = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${assignmentId}/publish`,
      { id: assignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The bank is shared with the class outside the target, so publish needs the ack.
        body: JSON.stringify({ acknowledgeExposure: true }),
      },
      cookie(),
    );
    const published = await publishPost(publish.request, { params: publish.params });
    expect(published.status, await published.clone().text()).toBe(200);

    // Created after publish: a class outside the target still draws every bank item.
    as(studentB.user);
    outsideAttemptId = await startPractice(4);
    await completeAttempt(outsideAttemptId);
  });

  afterAll(async () => {
    await cleanupTeacherAssignments(teacher.user.id);
    await cleanupQuizAttempts(studentA.user.id);
    await cleanupQuizAttempts(studentB.user.id);
    await cleanupQuestions(teacher.user.id, 'seed-question-');
    await cleanupQuestions(teacher.user.id, 'seal-review-');
    await service.from('question_banks').delete().eq('id', mixedBankId);
    await cleanupOrganizationDeep(orgId);
  });

  it('withholds the sealed item and reports the count and the close', async () => {
    const payload = await review(studentA.user, partialAttemptId);

    expect(payload.heldCount).toBe(1);
    expect(new Date(payload.heldUntil ?? '').toISOString()).toBe(deadline);
    // Both served closed items stay in the denominator; the bound one is held, not subtracted.
    expect(payload.gradable_questions, 'the served closed denominator stays whole').toBe(2);

    const visible = partialIds.filter((id) => id !== partialHeldId);
    expect(payload.questions.map((question) => question.id).toSorted()).toEqual(visible.toSorted());
    // A held item is absent, so the open count is what is visible: the one open item.
    expect(payload.questions.filter((question) => question.type === 'open')).toHaveLength(1);

    // The history badge must divide by the same served denominator as the review (#1209).
    const listed = await listedRow(studentA.user, partialAttemptId);
    expect(listed.gradable_questions, 'the list agrees with the review').toBe(
      payload.gradable_questions,
    );

    expect(payload.score, 'the score is untouched').toBe(partialScore);
    // #1597: the review renders the visible items only, so their answers are the only keys it may
    // name. The held item was answered before the seal, and its row must not leave the server.
    expect(Object.keys(payload.answers).toSorted()).toEqual(visible.toSorted());
    expect(payload.answers).not.toHaveProperty(partialHeldId);
  });

  it('names the held items of a running practice attempt and hides their answers', async () => {
    const payload = await review(studentA.user, runningAttemptId);

    // The attempt still runs: the item comes back at the close, so nothing expires here.
    expect(payload.completed_at).toBeNull();
    expect(payload.total_questions, 'the served denominator is untouched').toBe(3);
    expect(payload.heldCount).toBe(1);
    expect(new Date(payload.heldUntil ?? '').toISOString()).toBe(deadline);

    const visible = runningIds.filter((id) => id !== partialHeldId);
    expect(payload.questions.map((question) => question.id).toSorted()).toEqual(visible.toSorted());
    // The draft saved before the seal named both closed items; the resume keeps the visible one and
    // must not carry the held one (#1597).
    expect(Object.keys(payload.answers)).toEqual([draftKeptId]);
    expect(payload.answers).not.toHaveProperty(partialHeldId);
  });

  it('completes a running attempt while an item is held, from the answers it shows', async () => {
    const visible = runningSubmitIds.filter((id) => id !== partialHeldId);
    const response = await submitAttempt(runningSubmitAttemptId, visible);
    expect(response.status, await response.clone().text()).toBe(200);

    const completed = await review(studentA.user, runningSubmitAttemptId);
    expect(completed.completed_at).not.toBeNull();
    expect(completed.heldCount, 'the held item is still held after the submit').toBe(1);
    expect(completed.questions.map((question) => question.id).toSorted()).toEqual(
      visible.toSorted(),
    );
    expect(Object.keys(completed.answers).toSorted()).toEqual(visible.toSorted());
  });

  it('serves an empty question list with the notice when every item is held', async () => {
    const payload = await review(studentA.user, allAttemptId);

    expect(payload.questions).toEqual([]);
    expect(payload.heldCount).toBe(payload.total_questions);
    expect(new Date(payload.heldUntil ?? '').toISOString()).toBe(deadline);
    expect(payload.gradable_questions).toBe(1);
    expect(payload.score).toBe(allScore);
    expect(payload.answers, 'a held item names no answer').toEqual({});
  });

  it('leaves an attempt of a class outside the window unchanged', async () => {
    const payload = await review(studentB.user, outsideAttemptId);

    expect(payload).not.toHaveProperty('heldCount');
    expect(payload).not.toHaveProperty('heldUntil');
    expect(payload.questions).toHaveLength(payload.total_questions);
    expect(Object.keys(payload.answers)).toHaveLength(payload.total_questions);
  });

  it('keeps a withheld item held until it is released', async () => {
    // The hold is a teacher decision inside the live window (R10); it outlives the window.
    expect((await hold(allItem)).status).toBe(200);
    await service.from('teacher_assignments').update({ deadline: PAST() }).eq('id', assignmentId);

    const held = await review(studentA.user, allAttemptId);
    expect(held.questions).toEqual([]);
    expect(held.heldCount, 'the withheld item is still held').toBe(1);
    expect(held.heldUntil, 'a withheld item has no date to show').toBeNull();
    expect(held.gradable_questions).toBe(1);
    expect(held.answers, 'the withheld item names no answer').toEqual({});

    expect((await release(allItem)).status).toBe(200);

    const released = await review(studentA.user, allAttemptId);
    expect(released.heldCount ?? 0, 'the notice disappears after the release').toBe(0);
    expect(released).not.toHaveProperty('heldUntil');
    expect(released.questions.map((question) => question.id)).toEqual([allItem]);
    expect(Object.keys(released.answers)).toEqual([allItem]);
  });

  it('returns the sealed questions and no notice once the window has closed', async () => {
    // The previous test closed the window; the automatic hold ends with it (R10).
    const payload = await review(studentA.user, partialAttemptId);

    expect(payload.questions.map((question) => question.id).toSorted()).toEqual(
      partialIds.toSorted(),
    );
    expect(payload.heldCount ?? 0).toBe(0);
    expect(payload).not.toHaveProperty('gradable_questions');
    expect(Object.keys(payload.answers).toSorted()).toEqual(partialIds.toSorted());
  });

  it('returns the held item to a running attempt after the close and accepts its answer', async () => {
    const returned = await review(studentA.user, runningAttemptId);
    expect(returned.completed_at, 'the attempt never expired').toBeNull();
    expect(returned.heldCount ?? 0, 'the notice ends with the window').toBe(0);
    expect(returned.questions.map((question) => question.id).toSorted()).toEqual(
      runningIds.toSorted(),
    );

    // The item a seal held is answerable once it is back.
    const response = await submitAttempt(runningAttemptId, [partialHeldId]);
    expect(response.status, await response.clone().text()).toBe(200);

    const completed = await review(studentA.user, runningAttemptId);
    expect(completed.completed_at).not.toBeNull();
    expect(completed.questions.map((question) => question.id).toSorted()).toEqual(
      runningIds.toSorted(),
    );
    expect(Object.keys(completed.answers)).toEqual([partialHeldId]);
  });

  it('names no answer for an item withheld from an assignment review', async () => {
    // A separate run, so its close does not disturb the window above: one item, held back (R10).
    as(teacher.user);
    const createdResponse = await createAssignmentPost(
      createNextRequest(
        'http://localhost/api/v1/teacher/assignments',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: `seal-review-withheld-${Date.now()}`,
            deadline: FUTURE(),
            showResults: true,
          }),
        },
        cookie(),
      ),
    );
    expect(createdResponse.status, await createdResponse.clone().text()).toBe(201);
    const withheldAssignmentId = (await json<{ data: { id: string } }>(createdResponse)).data.id;

    const addQuestion = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${withheldAssignmentId}/questions`,
      { id: withheldAssignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionIds: [allItem] }),
      },
      cookie(),
    );
    expect(
      (await addQuestionsPost(addQuestion.request, { params: addQuestion.params })).status,
    ).toBe(200);

    const targets = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${withheldAssignmentId}/targets`,
      { id: withheldAssignmentId },
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groupIds: [groupA] }),
      },
      cookie(),
    );
    expect((await targetsPut(targets.request, { params: targets.params })).status).toBe(200);

    const publish = createNextRequestWithParams(
      `http://localhost/api/v1/teacher/assignments/${withheldAssignmentId}/publish`,
      { id: withheldAssignmentId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledgeExposure: true }),
      },
      cookie(),
    );
    const published = await publishPost(publish.request, { params: publish.params });
    expect(published.status, await published.clone().text()).toBe(200);
    expect((await hold(allItem, withheldAssignmentId)).status).toBe(200);

    const attemptId = await startAssignment(withheldAssignmentId);
    await completeAttempt(attemptId);
    await closeAssignment(withheldAssignmentId);

    const payload = await review(studentA.user, attemptId);
    expect(payload.questions, 'the withheld item is absent from the review').toEqual([]);
    expect(payload, 'an assignment attempt never carries the practice notice').not.toHaveProperty(
      'heldCount',
    );
    expect(payload.answers, 'the withheld item names no answer').toEqual({});
  });
});
