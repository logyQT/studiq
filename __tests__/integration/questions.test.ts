import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { FIXTURE_MODEL_ANSWER, fixtureExplanation } from '#test/helpers/question-text';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import {
  useRealSupabase,
  cleanupFlashcardTopics,
  cleanupOrganizationByName,
  cleanupQuestions,
  createServiceClient,
  mockSignedInUser,
  mockUser,
} from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  requiredAt,
} from '#test/integration/test-utils';
import { DELETE, GET, PUT } from '@/app/(backend)/api/v1/questions/[id]/route';
import { POST as createBankPost } from '@/app/(backend)/api/v1/questions/banks/route';
import { GET as GET_LIST, POST } from '@/app/(backend)/api/v1/questions/route';
import { POST as createTopicPost } from '@/app/(backend)/api/v1/topics/route';

const suiteId = crypto.randomUUID().slice(0, 8);

/** Fields of the question payloads these tests read. */
interface QuestionPayload {
  id: string;
  content: string;
  type: string;
  question_answers: unknown[];
  topics?: { id: string; name: string }[];
  question_topic_assignments?: unknown;
}

interface QuestionEnvelope {
  success: boolean;
  data: QuestionPayload;
}

interface QuestionListEnvelope {
  data: QuestionPayload[];
}

/** Create endpoints return the new row id under the standard envelope. */
interface CreatedIdEnvelope {
  data: { id: string };
}

/** Bodies where only the success flag is asserted. */
interface ApiEnvelope {
  success: boolean;
}

describe(`Questions Integration`, () => {
  let educator!: BeforeResult;
  let student!: TestUserFixture;
  let manager!: TestUserFixture;
  let stranger!: BeforeResult;
  let orgId!: string;

  beforeAll(async () => {
    // Educator creates the org via the API and becomes its admin member.
    educator = await before({ role: 'educator', org: true });
    orgId = educator.orgId!;
    student = await createTestUser({ role: 'student' });
    manager = await createTestUser({ role: 'manager' });
    // Another educator's unshared topic: this educator cannot read it (#1541).
    stranger = await before({ role: 'educator', topics: 1 });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    useRealSupabase();
    // Keep the org's question set clean between tests.
    // Scope cleanup to THIS suite's questions only via content prefix.
    await cleanupQuestions(educator.user.id, `copy-${suiteId}`);
    // The create path now enforces `max_question_banks` (#183), so leaked
    // per-test banks would push later tests over the plan limit. Questions
    // cascade with their bank.
    const service = createServiceClient();
    await service.from('question_banks').delete().eq('created_by', educator.user.id);
  });

  afterAll(async () => {
    await cleanupFlashcardTopics(stranger.user.id);
    await cleanupFlashcardTopics(educator.user.id, `q-test-topic-${suiteId}`);
    await cleanupFlashcardTopics(educator.user.id, `copy-${suiteId}-topic-`);
    await cleanupOrganizationByName('seed-org-');
  });

  const orgCookies = () => ({ active_org_id: orgId });

  async function createBank(name: string): Promise<string> {
    mockUser(educator.user);
    const req = createNextRequest(
      'http://localhost/api/v1/questions/banks',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      },
      orgCookies(),
    );
    const res = await createBankPost(req);
    const body = await json<CreatedIdEnvelope>(res);
    if (res.status !== 201) throw new Error(`bank create failed: ${JSON.stringify(body)}`);
    return body.data.id;
  }

  async function createQuestion(
    content: string,
    opts: { type?: 'mcq' | 'true_false'; topicIds?: string[] } = {},
  ): Promise<{ id: string; bankId: string }> {
    const bankId = await createBank(`q-test-bank-${suiteId}-${Date.now()}-${Math.random()}`);
    mockUser(educator.user);
    const prefixedContent = `copy-${suiteId}-${content}`;
    const req = createNextRequest(
      'http://localhost/api/v1/questions',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bankId,
          type: opts.type ?? 'mcq',
          content: prefixedContent,
          explanation: fixtureExplanation(content),
          answers: [{ content: 'Answer', isCorrect: true, orderIndex: 0 }],
          ...(opts.topicIds ? { topicIds: opts.topicIds } : {}),
        }),
      },
      orgCookies(),
    );
    const res = await POST(req);
    const body = await json<QuestionEnvelope>(res);
    if (res.status !== 201) throw new Error(`question create failed: ${JSON.stringify(body)}`);
    return { id: body.data.id, bankId };
  }

  async function createTopic(name: string): Promise<string> {
    mockUser(educator.user);
    const req = createNextRequest(
      'http://localhost/api/v1/topics',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      },
      orgCookies(),
    );
    const res = await createTopicPost(req);
    const body = await json<CreatedIdEnvelope>(res);
    if (res.status !== 201) throw new Error(`topic create failed: ${JSON.stringify(body)}`);
    return body.data.id;
  }

  describe('POST /api/v1/questions', () => {
    it('creates a question and returns 201', async () => {
      mockUser(educator.user);

      const bankReq = createNextRequest(
        'http://localhost/api/v1/questions/banks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: `q-test-Main Bank-${suiteId}` }),
        },
        orgCookies(),
      );
      const bankRes = await createBankPost(bankReq);
      const bankBody = await json<CreatedIdEnvelope>(bankRes);
      expect(bankRes.status).toBe(201);
      expect(bankBody.data.id).toBeDefined();

      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId: bankBody.data.id,
            type: 'mcq',
            content: `copy-${suiteId}-What is 2+2?`,
            explanation: fixtureExplanation('2+2'),
            answers: [
              { content: '4', isCorrect: true, orderIndex: 0 },
              { content: '5', isCorrect: false, orderIndex: 1 },
            ],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<QuestionEnvelope>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
      expect(body.data.content).toBe(`copy-${suiteId}-What is 2+2?`);
      expect(body.data.question_answers).toBeDefined();
    });

    it('refuses a topic the caller cannot use and writes no question (#1541)', async () => {
      const bankId = await createBank(`q-test-bank-${suiteId}-foreign-topic`);
      const foreignTopicId = requiredAt(stranger.created.topics, 0, 'foreign topic');
      const content = `copy-${suiteId}-foreign-topic`;
      mockUser(educator.user);

      const response = await POST(
        createNextRequest(
          'http://localhost/api/v1/questions',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bankId,
              type: 'mcq',
              content,
              explanation: fixtureExplanation('foreign topic'),
              answers: [{ content: 'Answer', isCorrect: true, orderIndex: 0 }],
              topicIds: [foreignTopicId],
            }),
          },
          orgCookies(),
        ),
      );

      expect(response.status, await response.clone().text()).toBe(404);
      const { data } = await createServiceClient()
        .from('questions')
        .select('id')
        .eq('content', content);
      expect(data).toEqual([]);
    });

    it('returns 422 when content is empty', async () => {
      mockUser(educator.user);

      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId: '00000000-0000-4000-8000-000000000099',
            type: 'mcq',
            content: '',
            explanation: fixtureExplanation('empty-content'),
            answers: [{ content: 'Answer', isCorrect: true }],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('returns 422 when answers array is empty', async () => {
      mockUser(educator.user);

      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId: '00000000-0000-4000-8000-000000000099',
            type: 'mcq',
            content: 'Question',
            explanation: fixtureExplanation('empty-answers'),
            answers: [],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('creates an open-answer question without answers and returns 201', async () => {
      const bankId = await createBank(`q-test-open-bank-${suiteId}`);

      mockUser(educator.user);
      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId,
            type: 'open',
            content: `copy-${suiteId}-Opisz drugą zasadę dynamiki Newtona.`,
            modelAnswer: FIXTURE_MODEL_ANSWER,
            answers: [],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<QuestionEnvelope>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
      expect(body.data.type).toBe('open');
      expect(body.data.question_answers).toEqual([]);

      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${body.data.id}`,
        { id: body.data.id },
        undefined,
        orgCookies(),
      );
      const getResponse = await GET(request, { params });
      const getBody = await json<QuestionEnvelope>(getResponse);

      expect(getResponse.status).toBe(200);
      expect(getBody.data.id).toBe(body.data.id);
      expect(getBody.data.question_answers).toEqual([]);
    });

    it('round-trips topic assignments through create, list and update', async () => {
      const bankId = await createBank(`q-test-topic-bank-${suiteId}`);
      const topicName = `q-test-topic-${suiteId}`;
      const topicId = await createTopic(topicName);

      // The topic link write of an update needs a real session (#1541).
      await mockSignedInUser(educator.user);
      const createReq = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId,
            type: 'mcq',
            content: `copy-${suiteId}-Topic question`,
            explanation: fixtureExplanation('topic'),
            topicIds: [topicId],
            answers: [{ content: 'Answer', isCorrect: true, orderIndex: 0 }],
          }),
        },
        orgCookies(),
      );
      const createRes = await POST(createReq);
      const createBody = await json<QuestionEnvelope>(createRes);

      expect(createRes.status).toBe(201);
      expect(createBody.data.topics).toEqual([{ id: topicId, name: topicName }]);
      expect(createBody.data.question_topic_assignments).toBeUndefined();

      const listReq = createNextRequest(
        `http://localhost/api/v1/questions?bankId=${bankId}`,
        undefined,
        orgCookies(),
      );
      const listRes = await GET_LIST(listReq);
      const listBody = await json<QuestionListEnvelope>(listRes);

      expect(listRes.status).toBe(200);
      expect(listBody.data).toHaveLength(1);
      expect(requiredAt(listBody.data, 0, 'question').topics).toEqual([
        { id: topicId, name: topicName },
      ]);

      // A content edit that resubmits the hydrated topicIds must keep the
      // assignment — the pre-fix dialog always sent [] here and silently cleared it.
      const keep = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${createBody.data.id}`,
        { id: createBody.data.id },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Updated (topic kept)', topicIds: [topicId] }),
        },
        orgCookies(),
      );
      const keepRes = await PUT(keep.request, { params: keep.params });
      const keepBody = await json<QuestionEnvelope>(keepRes);

      expect(keepRes.status).toBe(200);
      expect(keepBody.data.topics).toEqual([{ id: topicId, name: topicName }]);

      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${createBody.data.id}`,
        { id: createBody.data.id },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Updated', topicIds: [] }),
        },
        orgCookies(),
      );
      const putRes = await PUT(request, { params });
      const putBody = await json<QuestionEnvelope>(putRes);

      expect(putRes.status).toBe(200);
      expect(putBody.data.topics).toEqual([]);
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bankId: '00000000-0000-4000-8000-000000000099',
          type: 'mcq',
          content: 'Question',
          explanation: fixtureExplanation('anonymous'),
          answers: [{ content: 'Answer', isCorrect: true }],
        }),
      });

      const response = await POST(req);
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });

    it('returns 403 when using another users bankId', async () => {
      // Bank owned by the educator (org admin) — created through the real API.
      const bankId = await createBank(`q-test-foreign-bank-${suiteId}`);

      mockUser(student);

      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'mcq',
            content: 'Question',
            explanation: fixtureExplanation('foreign-bank'),
            bankId,
            answers: [{ content: 'Answer', isCorrect: true }],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
    });

    it('returns 404 when bankId does not exist', async () => {
      mockUser(educator.user);

      const req = createNextRequest(
        'http://localhost/api/v1/questions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'mcq',
            content: 'Question',
            explanation: fixtureExplanation('missing-bank'),
            bankId: '00000000-0000-4000-8000-000000000099',
            answers: [{ content: 'Answer', isCorrect: true }],
          }),
        },
        orgCookies(),
      );

      const response = await POST(req);
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(404);
      expect(body.success).toBe(false);
    });
  });

  describe('GET /api/v1/questions', () => {
    it('returns questions list', async () => {
      mockUser(educator.user);

      const req = createNextRequest('http://localhost/api/v1/questions', undefined, orgCookies());
      const response = await GET_LIST(req);
      const body = await json<QuestionListEnvelope>(response);

      expect(response.status).toBe(200);
      expect(Array.isArray(body.data)).toBe(true);
    });

    it('filters by type', async () => {
      // Seed exactly one true_false question via the API (bank + question).
      await createQuestion('True or False?', { type: 'true_false' });

      mockUser(educator.user);
      const req = createNextRequest(
        'http://localhost/api/v1/questions?type=true_false',
        undefined,
        orgCookies(),
      );
      const response = await GET_LIST(req);
      const body = await json<QuestionListEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.data.length).toBe(1);
      expect(requiredAt(body.data, 0, 'question').type).toBe('true_false');
    });

    it('filters by topicIds', async () => {
      // A fresh topic per suite run: no other question in the org can match it.
      const topicId = await createTopic(`copy-${suiteId}-topic-${Date.now()}`);
      const tagged = await createQuestion('Tagged question', { topicIds: [topicId] });
      await createQuestion('Untagged question');

      mockUser(educator.user);
      const req = createNextRequest(
        `http://localhost/api/v1/questions?topicIds=${topicId}`,
        undefined,
        orgCookies(),
      );
      const response = await GET_LIST(req);
      const body = await json<QuestionListEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.data.map((q: { id: string }) => q.id)).toEqual([tagged.id]);
    });
  });

  describe('GET /api/v1/questions/:id', () => {
    it('returns question when found', async () => {
      const { id } = await createQuestion('Get Me');

      mockUser(educator.user);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        undefined,
        orgCookies(),
      );
      const response = await GET(request, { params });
      const body = await json<QuestionEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.data.content).toBe(`copy-${suiteId}-Get Me`);
    });

    it('returns 404 when question does not exist', async () => {
      mockUser(educator.user);

      const fakeId = '00000000-0000-4000-8000-000000000099';
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${fakeId}`,
        { id: fakeId },
        undefined,
        orgCookies(),
      );
      const response = await GET(request, { params });
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(404);
      expect(body.success).toBe(false);
    });
  });

  describe('PUT /api/v1/questions/:id', () => {
    it('updates own question and returns 200', async () => {
      const { id } = await createQuestion('Original');

      mockUser(educator.user);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Updated' }),
        },
        orgCookies(),
      );
      const response = await PUT(request, { params });
      const body = await json<QuestionEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.data.content).toBe('Updated');
    });

    // The unit tests use a double: the replace function needs the real database and RLS.
    it('adds, removes and clears topic links beside a carried unreadable topic (#1541)', async () => {
      const ownTopicId = await createTopic(`copy-${suiteId}-topic-links-${Date.now()}`);
      const foreignTopicId = requiredAt(stranger.created.topics, 0, 'foreign topic');
      const { id } = await createQuestion('Link writes');
      const service = createServiceClient();
      const { error } = await service
        .from('question_topic_assignments')
        .insert({ question_id: id, topic_id: foreignTopicId });
      if (error) throw new Error(error.message);

      // `content` is sent too: an update with no column field answers 403 before the links.
      const content = `copy-${suiteId}-link-writes`;

      async function putAndReadLinks(topicIds: string[]): Promise<string[]> {
        await mockSignedInUser(educator.user);
        const { request, params } = createNextRequestWithParams(
          `http://localhost/api/v1/questions/${id}`,
          { id },
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, topicIds }),
          },
          orgCookies(),
        );
        const response = await PUT(request, { params });
        expect(response.status, await response.clone().text()).toBe(200);
        const { data, error: readError } = await service
          .from('question_topic_assignments')
          .select('topic_id')
          .eq('question_id', id);
        if (readError) throw new Error(readError.message);
        return data.map((link) => link.topic_id).toSorted();
      }

      expect(await putAndReadLinks([foreignTopicId, ownTopicId])).toEqual(
        [ownTopicId, foreignTopicId].toSorted(),
      );
      expect(await putAndReadLinks([foreignTopicId])).toEqual([foreignTopicId]);
      expect(await putAndReadLinks([])).toEqual([]);
    });

    it('converts an mcq question to open and clears its options', async () => {
      const { id } = await createQuestion('Convert Me');

      // The option write needs the author's own session (#1647).
      await mockSignedInUser(educator.user);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'open', answers: [], modelAnswer: FIXTURE_MODEL_ANSWER }),
        },
        orgCookies(),
      );
      const response = await PUT(request, { params });
      const body = await json<QuestionEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.data.type).toBe('open');
      expect(body.data.question_answers).toEqual([]);
    });

    it('returns 403 when updating another user question', async () => {
      // Educator owns the question; manager (non-member) tries to update it.
      const { id } = await createQuestion('Teacher Question');

      mockUser(manager);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: 'Hacked' }),
        },
        orgCookies(),
      );
      const response = await PUT(request, { params });
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
    });
  });

  describe('DELETE /api/v1/questions/:id', () => {
    it('deletes own question and returns 200', async () => {
      const { id } = await createQuestion('To Delete');

      mockUser(educator.user);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        { method: 'DELETE' },
        orgCookies(),
      );
      const response = await DELETE(request, { params });
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
    });

    it('returns 403 when deleting another user question', async () => {
      const { id } = await createQuestion('Teacher Question');

      mockUser(manager);
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/questions/${id}`,
        { id },
        { method: 'DELETE' },
        orgCookies(),
      );
      const response = await DELETE(request, { params });
      const body = await json<ApiEnvelope>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
    });
  });
});
