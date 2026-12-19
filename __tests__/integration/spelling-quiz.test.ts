import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupQuizAttempts,
  createServiceClient,
  mockUser,
  useRealSupabase,
} from '#test/integration/helpers';
import { createNextRequest, createNextRequestWithParams } from '#test/integration/test-utils';
import { POST as checkPost } from '@/app/(backend)/api/v1/quiz/[attemptId]/check/route';
import {
  GET as attemptGet,
  POST as attemptPost,
} from '@/app/(backend)/api/v1/quiz/[attemptId]/route';
import { POST as quizPost } from '@/app/(backend)/api/v1/quiz/new/route';
import { POST as createBankPost } from '@/app/(backend)/api/v1/questions/banks/route';
import { POST as createQuestionPost } from '@/app/(backend)/api/v1/questions/route';

interface IdEnvelope {
  data: { id: string };
}

interface CheckEnvelope {
  success: boolean;
  data: { correct: boolean | null; acceptedAnswers: string[] };
}

interface AttemptEnvelope {
  data: {
    id: string;
    questions: Array<{ type: string; question_answers: unknown[] }>;
    answers: Record<string, { text_answer: string | null; is_correct?: boolean }>;
  };
}

describe('Spelling question and instant feedback quiz', () => {
  let student!: BeforeResult;
  let bankId!: string;
  let questionId!: string;
  let attemptId!: string;
  const content = `spelling-${crypto.randomUUID().slice(0, 8)}-dom`;

  beforeAll(async () => {
    useRealSupabase();
    student = await before({ role: 'student' });
    mockUser(student.user);

    const bankRes = await createBankPost(
      createNextRequest('http://localhost/api/v1/questions/banks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `spelling-bank-${crypto.randomUUID().slice(0, 8)}` }),
      }),
    );
    bankId = (await json<IdEnvelope>(bankRes)).data.id;

    const questionRes = await createQuestionPost(
      createNextRequest('http://localhost/api/v1/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bankId,
          type: 'spelling',
          content,
          explanation: 'house is the English word for dom.',
          answers: [
            { content: 'house', isCorrect: true, orderIndex: 0 },
            { content: 'home', isCorrect: true, orderIndex: 1 },
          ],
        }),
      }),
    );
    expect(questionRes.status).toBe(201);
    questionId = (await json<IdEnvelope>(questionRes)).data.id;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockUser(student.user);
    await cleanupQuizAttempts(student.user.id);

    const quizRes = await quizPost(
      createNextRequest('http://localhost/api/v1/quiz/new', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionTypes: ['spelling'],
          questionCount: 1,
          feedbackMode: 'immediate',
        }),
      }),
    );
    expect(quizRes.status).toBe(201);
    attemptId = (await json<IdEnvelope>(quizRes)).data.id;
  });

  afterAll(async () => {
    await cleanupQuizAttempts(student.user.id);
    if (bankId) await createServiceClient().from('question_banks').delete().eq('id', bankId);
  });

  it('hides accepted spellings, checks one answer, then grades the submitted quiz', async () => {
    const detail = createNextRequestWithParams(`http://localhost/api/v1/quiz/${attemptId}`, {
      attemptId,
    });
    const detailRes = await attemptGet(detail.request, { params: detail.params });
    const detailBody = await json<AttemptEnvelope>(detailRes);

    expect(detailRes.status).toBe(200);
    expect(detailBody.data.questions[0]?.type).toBe('spelling');
    expect(detailBody.data.questions[0]?.question_answers).toEqual([]);

    const check = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}/check`,
      { attemptId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answer: { questionId, textAnswer: 'hous' },
        }),
      },
    );
    const checkRes = await checkPost(check.request, { params: check.params });
    const checkBody = await json<CheckEnvelope>(checkRes);

    expect(checkRes.status).toBe(200);
    expect(checkBody.data.correct).toBe(false);
    expect(checkBody.data.acceptedAnswers).toEqual(['house', 'home']);

    const submit = createNextRequestWithParams(
      `http://localhost/api/v1/quiz/${attemptId}`,
      { attemptId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          answers: [{ questionId, textAnswer: 'HOUSE' }],
        }),
      },
    );
    const submitRes = await attemptPost(submit.request, { params: submit.params });
    expect(submitRes.status).toBe(200);

    const reviewed = createNextRequestWithParams(`http://localhost/api/v1/quiz/${attemptId}`, {
      attemptId,
    });
    const reviewedRes = await attemptGet(reviewed.request, { params: reviewed.params });
    const reviewedBody = await json<AttemptEnvelope>(reviewedRes);

    expect(reviewedBody.data.questions[0]?.question_answers).toHaveLength(2);
    expect(reviewedBody.data.answers[questionId]?.text_answer).toBe('HOUSE');
    expect(reviewedBody.data.answers[questionId]?.is_correct).toBe(true);
  });
});
