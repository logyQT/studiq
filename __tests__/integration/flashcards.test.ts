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
  cleanupFlashcardDecks,
  cleanupFlashcards,
  createServiceClient,
  cleanupFlashcardTopics,
  mockSignedInUser,
  mockUser,
} from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  requiredAt,
} from '#test/integration/test-utils';
import {
  DELETE as deleteFn,
  GET as getById,
  PUT as update,
} from '@/app/(backend)/api/v1/flashcards/[id]/route';
import { POST as batchAction } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { GET, POST } from '@/app/(backend)/api/v1/flashcards/route';

const suiteId = crypto.randomUUID().slice(0, 8);

interface FlashcardItem {
  id: string;
  front: string;
  flashcard_topic_assignments?: Array<{ topic_id: string }> | null;
}

/** Any flashcards response: failure paths only read `success`. */
interface StatusBody {
  success: boolean;
}

/** `GET /api/v1/flashcards` list body. */
interface ListBody {
  success: boolean;
  data: { items: FlashcardItem[]; nextCursor?: string | null; hasMore?: boolean };
}

/** A single flashcard (`POST`, `GET /:id`, `PUT`). */
interface CardBody {
  success: boolean;
  data: FlashcardItem;
}

/** `POST /api/v1/flashcards/batch/create`. */
interface CreateBatchBody {
  success: boolean;
  data: FlashcardItem[];
}

/** `POST /api/v1/flashcards/batch/delete`. */
interface DeleteBatchBody {
  success: boolean;
  data: { deleted: number };
}

function batchDeleteRequest(ids: string[]) {
  return createNextRequestWithParams(
    'http://localhost/api/v1/flashcards/batch/delete',
    { action: 'delete' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    },
  );
}

/** Batch create into `deckId`, linking every new card to `topicIds`. */
function createWithTopics(front: string, deckId: string, topicIds: string[]) {
  const { request, params } = createNextRequestWithParams(
    'http://localhost/api/v1/flashcards/batch/create',
    { action: 'create' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards: [{ front, back: 'A' }], deckId, topicIds }),
    },
  );
  return batchAction(request, { params });
}

async function listCards(front: string) {
  const request = createNextRequest(
    `http://localhost/api/v1/flashcards?q=${encodeURIComponent(front)}`,
  );
  const body = await json<ListBody>(await GET(request));
  return body.data.items;
}

describe(`Flashcards Integration`, () => {
  let teacher!: BeforeResult;
  let student!: TestUserFixture;
  let other!: TestUserFixture;
  let stranger!: BeforeResult;
  let topicId!: string;
  let foreignTopicId!: string;
  let deckId!: string;

  beforeAll(async () => {
    // Fresh educator + topic/deck/flashcards via the real API (seedViaApi).
    teacher = await before({ role: 'educator', topics: 1, decks: 1, flashcards: 6 });
    topicId = requiredAt(teacher.created.topics, 0, 'seeded topic');
    deckId = requiredAt(teacher.created.decks, 0, 'seeded deck');
    // Another educator's unshared topic: the teacher cannot read it (#1515).
    stranger = await before({ role: 'educator', topics: 1 });
    foreignTopicId = requiredAt(stranger.created.topics, 0, 'foreign topic');
    // Student visibility check + manager for 403 checks.
    student = await createTestUser({ role: 'student' });
    other = await createTestUser({ role: 'manager' });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    useRealSupabase();
    // Clear test-created content from the previous test (seed content uses
    // 'seed-' prefixes and is preserved; cleaned up in afterAll).
    for (const user of [teacher.user, student, other]) {
      await cleanupFlashcards(user.id, 'fc-');
      await cleanupFlashcardTopics(user.id, 'topic-');
      await cleanupFlashcardDecks(user.id, 'deck-');
    }
  });

  afterAll(async () => {
    await cleanupFlashcardTopics(stranger.user.id);
    for (const user of [teacher.user, student, other]) {
      await cleanupFlashcards(user.id);
      await cleanupFlashcardTopics(user.id);
      await cleanupFlashcardDecks(user.id);
    }
  });

  describe('POST /api/v1/flashcards', () => {
    it('creates a flashcard and returns 201', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: `fc-${suiteId}-What is 2+2?`, back: '4', deckId }),
      });

      const response = await POST(req);
      const body = await json<CardBody>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
      expect(body.data.front).toBe(`fc-${suiteId}-What is 2+2?`);
    });

    it('creates a flashcard with topicIds', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          front: `fc-${suiteId}-Topic Card`,
          back: 'Answer',
          topicIds: [topicId],
          deckId,
        }),
      });

      const response = await POST(req);
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
    });

    it('creates a flashcard with deckId', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: `fc-${suiteId}-Deck Card`, back: 'Answer', deckId }),
      });

      const response = await POST(req);
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
    });

    it('returns 422 when front is empty', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: '', back: 'Answer', deckId }),
      });

      const response = await POST(req);
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/flashcards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: 'Q', back: 'A', deckId }),
      });

      const response = await POST(req);
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });
  });

  describe('GET /api/v1/flashcards', () => {
    it('returns flashcards list for authenticated user', async () => {
      mockUser(teacher.user);

      const req = createNextRequest('http://localhost/api/v1/flashcards');
      const response = await GET(req);
      const body = await json<ListBody>(response);

      expect(response.status).toBe(200);
      expect(Array.isArray(body.data.items)).toBe(true);
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const req = createNextRequest('http://localhost/api/v1/flashcards');
      const response = await GET(req);
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });

    it('filters by topicIds', async () => {
      mockUser(teacher.user);

      await POST(
        createNextRequest('http://localhost/api/v1/flashcards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            front: `fc-${suiteId}-Filtered Card`,
            back: 'Answer',
            topicIds: [topicId],
            deckId,
          }),
        }),
      );

      const req = createNextRequest(`http://localhost/api/v1/flashcards?topicIds=${topicId}`);
      const response = await GET(req);
      const body = await json<ListBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.items.length).toBe(1);
      expect(body.data.items[0]?.front).toBe(`fc-${suiteId}-Filtered Card`);
    });

    it('filters to untagged cards and rejects untagged combined with topicIds', async () => {
      mockUser(teacher.user);
      const prefix = `fc-${suiteId}-untagged`;
      expect((await createWithTopics(`${prefix}-a`, deckId, [])).ok).toBe(true);
      expect((await createWithTopics(`${prefix}-b`, deckId, [topicId])).ok).toBe(true);

      const request = createNextRequest(
        `http://localhost/api/v1/flashcards?q=${encodeURIComponent(prefix)}&untagged=true`,
      );
      const response = await GET(request);
      const body = await json<ListBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.items.map((card) => card.front)).toEqual([`${prefix}-a`]);
      expect(Object.keys(body.data).toSorted()).toEqual(['hasMore', 'items', 'nextCursor']);

      const refused = await GET(
        createNextRequest(`http://localhost/api/v1/flashcards?untagged=true&topicIds=${topicId}`),
      );
      const refusedBody = await json<StatusBody>(refused);
      expect(refused.status).toBe(422);
      expect(refusedBody.success).toBe(false);
    });

    it('returns only own flashcards for student', async () => {
      mockUser(student);

      const req = createNextRequest('http://localhost/api/v1/flashcards');
      const response = await GET(req);
      const body = await json<ListBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.items).toEqual([]);
    });

    it('returns flashcards list for student', async () => {
      mockUser(student);

      const req = createNextRequest('http://localhost/api/v1/flashcards');
      const response = await GET(req);
      const body = await json<ListBody>(response);

      expect(response.status).toBe(200);
      expect(Array.isArray(body.data.items)).toBe(true);
    });
  });

  describe('POST /api/v1/flashcards/batch/create', () => {
    it('bulk creates flashcards and returns 201', async () => {
      mockUser(teacher.user);

      const { request, params } = createNextRequestWithParams(
        'http://localhost/api/v1/flashcards/batch/create',
        { action: 'create' },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deckId: deckId,
            cards: [
              { front: `fc-${suiteId}-Q1`, back: 'A1' },
              { front: `fc-${suiteId}-Q2`, back: 'A2' },
            ],
          }),
        },
      );
      const response = await batchAction(request, { params });
      const body = await json<CreateBatchBody>(response);

      expect(response.status).toBe(201);
      expect(body.success).toBe(true);
      expect(body.data.length).toBe(2);
    });

    // Regression for #386: the AI chat sent `deckIds`, which Zod stripped, so
    // the cards were inserted without a deck and the request failed with 400.
    it('links bulk-created cards to the given deck', async () => {
      mockUser(teacher.user);
      const front = `fc-${suiteId}-linked-to-deck`;

      const { request, params } = createNextRequestWithParams(
        'http://localhost/api/v1/flashcards/batch/create',
        { action: 'create' },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deckId,
            cards: [{ front, back: 'A1' }],
          }),
        },
      );
      const response = await batchAction(request, { params });
      expect(response.status).toBe(201);

      const listRequest = createNextRequest(`http://localhost/api/v1/flashcards?deckIds=${deckId}`);
      const listResponse = await GET(listRequest);
      const listBody = await json<ListBody>(listResponse);
      const fronts = listBody.data.items.map((fc) => fc.front);

      expect(listResponse.status).toBe(200);
      expect(fronts).toContain(front);
    });

    it('returns 422 when cards array is empty', async () => {
      mockUser(teacher.user);

      const { request, params } = createNextRequestWithParams(
        'http://localhost/api/v1/flashcards/batch/create',
        { action: 'create' },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cards: [] }),
        },
      );
      const response = await batchAction(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(422);
      expect(body.success).toBe(false);
    });
  });

  async function createCards(count: number) {
    mockUser(teacher.user);
    const { request, params } = createNextRequestWithParams(
      'http://localhost/api/v1/flashcards/batch/create',
      { action: 'create' },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deckId,
          cards: Array.from({ length: count }, (_, i) => ({
            front: `fc-${suiteId}-delete-${i}`,
            back: `A${i}`,
          })),
        }),
      },
    );
    const response = await batchAction(request, { params });
    const body = await json<CreateBatchBody>(response);
    return body.data.map((fc) => fc.id);
  }

  describe('topic access on batch create (#1515)', () => {
    it('refuses a topic the caller cannot use and writes no card', async () => {
      mockUser(teacher.user);
      const front = `fc-${suiteId}-foreign-topic`;

      const response = await createWithTopics(front, deckId, [topicId, foreignTopicId]);

      expect(response.status).toBe(404);
      expect(await listCards(front)).toEqual([]);
    });

    it('accepts a topic the caller can use', async () => {
      mockUser(teacher.user);
      const front = `fc-${suiteId}-own-topic`;

      const response = await createWithTopics(front, deckId, [topicId]);

      expect(response.ok).toBe(true);
      const cards = await listCards(front);
      expect(cards.map((card) => card.flashcard_topic_assignments)).toEqual([
        [{ topic_id: topicId }],
      ]);
    });
  });

  describe('topic access on copy (#1541)', () => {
    it('copies only the topics the caller can read', async () => {
      mockUser(teacher.user);
      const front = `fc-${suiteId}-copy-topics`;
      expect((await createWithTopics(front, deckId, [topicId])).ok).toBe(true);
      const [source] = await listCards(front);
      if (!source) throw new Error('the source card was not created');
      // A link the API refuses, as shared content can carry one.
      const service = createServiceClient();
      const { error } = await service
        .from('flashcard_topic_assignments')
        .insert({ flashcard_id: source.id, topic_id: foreignTopicId });
      if (error) throw new Error(error.message);

      const { request, params } = createNextRequestWithParams(
        'http://localhost/api/v1/flashcards/batch/copy',
        { action: 'copy' },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [source.id], targetDeckId: deckId }),
        },
      );
      const response = await batchAction(request, { params });
      expect(response.ok, await response.clone().text()).toBe(true);

      const copies = (await listCards(front)).filter((card) => card.id !== source.id);
      expect(copies.map((card) => card.flashcard_topic_assignments)).toEqual([
        [{ topic_id: topicId }],
      ]);
    });
  });

  // The unit tests use a double: the upsert and the replace function need the real database.
  describe('topic link writes on a card that carries an unreadable topic (#1541)', () => {
    it('adds, removes and clears links through update and batch topics', async () => {
      // The replace function needs a real session: `service_role` may not execute it.
      await mockSignedInUser(teacher.user);
      const front = `fc-${suiteId}-link-writes`;
      expect((await createWithTopics(front, deckId, [])).ok).toBe(true);
      const [card] = await listCards(front);
      if (!card) throw new Error('the card was not created');
      const service = createServiceClient();
      const { error } = await service
        .from('flashcard_topic_assignments')
        .insert({ flashcard_id: card.id, topic_id: foreignTopicId });
      if (error) throw new Error(error.message);

      async function linked(): Promise<string[]> {
        const { data, error: readError } = await service
          .from('flashcard_topic_assignments')
          .select('topic_id')
          .eq('flashcard_id', card?.id ?? '');
        if (readError) throw new Error(readError.message);
        return data.map((link) => link.topic_id).toSorted();
      }

      async function put(topicIds: string[]) {
        const { request, params } = createNextRequestWithParams(
          `http://localhost/api/v1/flashcards/${card?.id}`,
          { id: card?.id ?? '' },
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            // `front` is sent too: an update with no column field answers 404 before the links.
            body: JSON.stringify({ front, topicIds }),
          },
        );
        const response = await update(request, { params });
        expect(response.status, await response.clone().text()).toBe(200);
      }

      async function batch(operation: 'add' | 'set', topicIds: string[]) {
        const { request, params } = createNextRequestWithParams(
          'http://localhost/api/v1/flashcards/batch/topics',
          { action: 'topics' },
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ids: [card?.id], operation, topicIds }),
          },
        );
        const response = await batchAction(request, { params });
        expect(response.status, await response.clone().text()).toBe(200);
      }

      const both = [topicId, foreignTopicId].toSorted();
      await put([foreignTopicId, topicId]);
      expect(await linked()).toEqual(both);
      await put([foreignTopicId]);
      expect(await linked()).toEqual([foreignTopicId]);
      await batch('add', [topicId, foreignTopicId]);
      expect(await linked()).toEqual(both);
      await batch('set', [topicId]);
      expect(await linked()).toEqual([topicId]);
      await put([]);
      expect(await linked()).toEqual([]);
    });
  });

  describe('POST /api/v1/flashcards/batch/delete', () => {
    it('deletes own cards and returns 200', async () => {
      const ids = await createCards(2);
      mockUser(teacher.user);

      const { request, params } = batchDeleteRequest(ids);
      const response = await batchAction(request, { params });
      const body = await json<DeleteBatchBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data).toEqual({ deleted: 2 });

      // The cards no longer exist.
      const { request: getRequest, params: getParams } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${requiredAt(ids, 0, 'created card id')}`,
        { id: requiredAt(ids, 0, 'created card id') },
      );
      const getResponse = await getById(getRequest, { params: getParams });
      expect(getResponse.status).toBe(404);
    });

    it('returns 403 when deleting another user cards and keeps them', async () => {
      const ids = await createCards(1);
      mockUser(other);

      const { request, params } = batchDeleteRequest(ids);
      const response = await batchAction(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);

      // Still present for the owner.
      mockUser(teacher.user);
      const { request: getRequest, params: getParams } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${requiredAt(ids, 0, 'created card id')}`,
        { id: requiredAt(ids, 0, 'created card id') },
      );
      const getResponse = await getById(getRequest, { params: getParams });
      expect(getResponse.status).toBe(200);
    });
  });

  describe('GET /api/v1/flashcards/:id', () => {
    it('returns flashcard when found', async () => {
      mockUser(teacher.user);

      const flashcardId = requiredAt(teacher.created.flashcards, 4, 'seeded flashcard');
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${flashcardId}`,
        { id: flashcardId },
      );
      const response = await getById(request, { params });
      const body = await json<CardBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.id).toBe(flashcardId);
      expect(body.data.front).toContain('seed-flashcard-front-');
    });

    it('returns 401 when not authenticated', async () => {
      mockUser(null);

      const { request, params } = createNextRequestWithParams(
        'http://localhost/api/v1/flashcards/some-id',
        { id: 'some-id' },
      );
      const response = await getById(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(401);
      expect(body.success).toBe(false);
    });
  });

  describe('PUT /api/v1/flashcards/:id', () => {
    it('updates own flashcard and returns 200', async () => {
      mockUser(teacher.user);

      const flashcardId = requiredAt(teacher.created.flashcards, 0, 'seeded flashcard');
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${flashcardId}`,
        { id: flashcardId },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front: 'Updated' }),
        },
      );
      const response = await update(request, { params });
      const body = await json<CardBody>(response);

      expect(response.status).toBe(200);
      expect(body.data.front).toBe('Updated');
    });

    it('replaces and clears topics with a topicIds-only PUT', async () => {
      await mockSignedInUser(teacher.user);
      const front = `fc-${suiteId}-topic-only-put`;
      expect((await createWithTopics(front, deckId, [])).ok).toBe(true);
      const [card] = await listCards(front);
      if (!card) throw new Error('the card was not created');

      async function putTopics(topicIds: string[]) {
        const { request, params } = createNextRequestWithParams(
          `http://localhost/api/v1/flashcards/${card?.id}`,
          { id: card?.id ?? '' },
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ topicIds }),
          },
        );
        const response = await update(request, { params });
        expect(response.status, await response.clone().text()).toBe(200);
        return json<CardBody>(response);
      }

      const tagged = await putTopics([topicId]);
      expect(tagged.data.flashcard_topic_assignments).toEqual([{ topic_id: topicId }]);
      const cleared = await putTopics([]);
      expect(cleared.data.flashcard_topic_assignments).toEqual([]);
    });

    it('returns 403 when updating another user flashcard', async () => {
      mockUser(other);

      const flashcardId = requiredAt(teacher.created.flashcards, 1, 'seeded flashcard');
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${flashcardId}`,
        { id: flashcardId },
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front: 'Hacked' }),
        },
      );
      const response = await update(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
    });
  });

  describe('DELETE /api/v1/flashcards/:id', () => {
    it('deletes own flashcard and returns 200', async () => {
      mockUser(teacher.user);

      const flashcardId = requiredAt(teacher.created.flashcards, 2, 'seeded flashcard');
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${flashcardId}`,
        { id: flashcardId },
        { method: 'DELETE' },
      );
      const response = await deleteFn(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(200);
      expect(body.success).toBe(true);
    });

    it('returns 403 when deleting another user flashcard', async () => {
      mockUser(other);

      const flashcardId = requiredAt(teacher.created.flashcards, 3, 'seeded flashcard');
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${flashcardId}`,
        { id: flashcardId },
        { method: 'DELETE' },
      );
      const response = await deleteFn(request, { params });
      const body = await json<StatusBody>(response);

      expect(response.status).toBe(403);
      expect(body.success).toBe(false);
    });
  });
});
