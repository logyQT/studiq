import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupFlashcardDecks,
  cleanupFlashcardPractice,
  cleanupFlashcardReviewState,
  cleanupFlashcards,
  mockSignedInUser,
  mockUser,
  useRealSupabase,
} from '#test/integration/helpers';
import { createNextRequest, createNextRequestWithParams } from '#test/integration/test-utils';
import { POST as batchPractice } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { GET as getNewCards } from '@/app/(backend)/api/v1/flashcards/practice/new/route';
import {
  GET as getSettings,
  PUT as putSettings,
} from '@/app/(backend)/api/v1/flashcards/practice/settings/route';

/**
 * The new cards per day a student sets themselves (#1352). Every request runs with the real
 * session of the student, so the policy of `user_study_settings` and the grants of the functions
 * apply as in the app.
 */

const CARDS = 8;
/** "Easy": the card leaves the learning steps, so it does not come back as a due review. */
const EASY = 4;

interface Settings {
  newCardsPerDay: number;
  newCardsIntroduced: number;
  remainingNewCards: number;
  totalNewCards: number;
  dailyReviewGoal: number;
}

async function read(): Promise<Settings> {
  const response = await getSettings(
    createNextRequest('http://localhost/api/v1/flashcards/practice/settings'),
  );
  expect(response.status).toBe(200);
  return (await json<{ data: Settings }>(response)).data;
}

async function put(body: unknown) {
  const response = await putSettings(
    createNextRequest('http://localhost/api/v1/flashcards/practice/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: await json<{ data?: Settings }>(response) };
}

/** The ids of the new cards the session would be offered now. */
async function offered(): Promise<string[]> {
  const response = await getNewCards(
    createNextRequest('http://localhost/api/v1/flashcards/practice/new?limit=100'),
  );
  expect(response.status).toBe(200);
  const body = await json<{ data: Array<{ id: string }> }>(response);
  return body.data.map((card) => card.id);
}

/** Rates each card "easy" once: a card seen for the first time counts as introduced today. */
async function introduce(ids: string[]) {
  const { request, params } = createNextRequestWithParams(
    'http://localhost/api/v1/flashcards/batch/practice',
    { action: 'practice' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'review',
        items: ids.map((flashcardId) => ({
          flashcardId,
          wasCorrect: true,
          confidenceLevel: EASY,
        })),
      }),
    },
  );
  const response = await batchPractice(request, { params });
  expect(response.status, await response.clone().text()).toBe(200);
}

describe('new cards per day set by the student (#1352)', () => {
  let student!: BeforeResult;
  let cardIds: string[];

  beforeAll(async () => {
    student = await before({ role: 'student', decks: 1, flashcards: CARDS });
    cardIds = student.created.flashcards;
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    useRealSupabase();
    await cleanupFlashcardPractice(student.user.id);
    await cleanupFlashcardReviewState(student.user.id);
    // A fresh settings row for each test: the default limit, nothing introduced.
    const { error } = await createSeedDb()
      .from('user_study_settings')
      .delete()
      .eq('user_id', student.user.id);
    if (error) throw new Error(error.message);
    await mockSignedInUser(student.user);
  });

  afterAll(async () => {
    await cleanupFlashcardPractice(student.user.id);
    await cleanupFlashcardReviewState(student.user.id);
    await cleanupFlashcards(student.user.id);
    await cleanupFlashcardDecks(student.user.id);
    await createSeedDb().from('user_study_settings').delete().eq('user_id', student.user.id);
  });

  it('starts with the default limit of 20, so every card is offered', async () => {
    const settings = await read();

    expect(settings).toMatchObject({ newCardsPerDay: 20, newCardsIntroduced: 0 });
    expect(await offered()).toHaveLength(CARDS);
  });

  it('sets the limit, and the sessions offer that many new cards', async () => {
    const { status, body } = await put({ newCardsPerDay: 3 });

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ newCardsPerDay: 3, remainingNewCards: 3 });
    expect(await offered()).toHaveLength(3);
  });

  it('offers none once the limit is introduced, and 2 more when the limit goes to 5', async () => {
    await put({ newCardsPerDay: 3 });
    const first = await offered();
    await introduce(first);

    expect(await read()).toMatchObject({ newCardsIntroduced: 3, remainingNewCards: 0 });
    expect(await offered()).toEqual([]);

    const { body } = await put({ newCardsPerDay: 5 });

    expect(body.data).toMatchObject({ newCardsPerDay: 5, remainingNewCards: 2 });
    const next = await offered();
    expect(next).toHaveLength(2);
    expect(next.filter((id) => first.includes(id))).toEqual([]);
  });

  it('gives 0 remaining and undoes nothing when the limit drops below what was introduced', async () => {
    await introduce(cardIds.slice(0, 3));

    const { body } = await put({ newCardsPerDay: 2 });

    expect(body.data).toMatchObject({
      newCardsPerDay: 2,
      newCardsIntroduced: 3,
      remainingNewCards: 0,
    });
    expect(await offered()).toEqual([]);
  });

  it('pauses new cards with 0 and offers them again when the limit is raised', async () => {
    const { status, body } = await put({ newCardsPerDay: 0 });

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ newCardsPerDay: 0, remainingNewCards: 0 });
    expect(await offered()).toEqual([]);

    await put({ newCardsPerDay: 4 });
    expect(await offered()).toHaveLength(4);
  });

  it('keeps the other setting when only one is sent', async () => {
    await put({ dailyReviewGoal: 7, newCardsPerDay: 5 });

    await put({ dailyReviewGoal: 9 });
    expect(await read()).toMatchObject({ dailyReviewGoal: 9, newCardsPerDay: 5 });

    await put({ newCardsPerDay: 8 });
    expect(await read()).toMatchObject({ dailyReviewGoal: 9, newCardsPerDay: 8 });
  });

  it('accepts the bounds 0 and 500', async () => {
    expect((await put({ newCardsPerDay: 500 })).body.data).toMatchObject({ newCardsPerDay: 500 });
    expect((await put({ newCardsPerDay: 0 })).body.data).toMatchObject({ newCardsPerDay: 0 });
  });

  it.each([
    ['negative', { newCardsPerDay: -1 }],
    ['over the maximum', { newCardsPerDay: 501 }],
    ['fractional', { newCardsPerDay: 2.5 }],
    ['text', { newCardsPerDay: '5' }],
    ['one invalid field beside a valid one', { dailyReviewGoal: 9, newCardsPerDay: -1 }],
    ['no field', {}],
  ])('answers 422 for %s and changes nothing', async (_label, body) => {
    await put({ dailyReviewGoal: 7, newCardsPerDay: 5 });

    const refused = await put(body);

    expect(refused.status).toBe(422);
    expect(await read()).toMatchObject({ dailyReviewGoal: 7, newCardsPerDay: 5 });
  });

  it('serves each student their own limit', async () => {
    // `before` leaves its own user mocked, so the session of the first student comes back here.
    const other = await before({ role: 'student' });
    await mockSignedInUser(student.user);
    await put({ newCardsPerDay: 3 });

    await mockSignedInUser(other.user);
    const theirs = await read();
    await mockSignedInUser(student.user);

    expect(theirs.newCardsPerDay).toBe(20);
    expect((await read()).newCardsPerDay).toBe(3);
    await createSeedDb().from('user_study_settings').delete().eq('user_id', other.user.id);
  });

  it('refuses a request without a session', async () => {
    mockUser(null);

    const { status } = await put({ newCardsPerDay: 3 });

    expect(status).toBe(401);
  });
});
