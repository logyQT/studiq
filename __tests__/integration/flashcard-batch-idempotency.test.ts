import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as batchAction } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupFlashcardDecks,
  cleanupFlashcards,
  mockSignedInUser,
  signInClient,
  useRealSupabase,
} from '#test/integration/helpers';
import {
  createNextRequestWithParams,
  createTypedServiceClient,
  requiredAt,
} from '#test/integration/test-utils';

/** A batch of cards that is sent again with its idempotency key is written once (#1514). */
describe('flashcard batch save with an idempotency key', () => {
  const db = createTypedServiceClient();
  let teacher!: BeforeResult;
  let other!: BeforeResult;
  let deckId!: string;

  beforeAll(async () => {
    teacher = await before({ role: 'educator', decks: 1 });
    other = await before({ role: 'educator' });
    deckId = requiredAt(teacher.created.decks, 0, 'seeded deck');
    useRealSupabase();
    await mockSignedInUser(teacher.user);
  });

  afterAll(async () => {
    await cleanupFlashcards(teacher.user.id);
    await cleanupFlashcardDecks(teacher.user.id);
  });

  async function send(idempotencyKey: string, front: string) {
    const { request, params } = createNextRequestWithParams(
      'http://localhost/api/v1/flashcards/batch/create',
      { action: 'create' },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idempotencyKey, deckId, cards: [{ front, back: 'A' }] }),
      },
    );
    const response = await batchAction(request, { params });
    const body = await json<{ data?: { id: string }[] }>(response);
    return { status: response.status, ids: (body.data ?? []).map((card) => card.id) };
  }

  async function written(front: string) {
    const { count, error } = await db
      .from('flashcards')
      .select('id', { count: 'exact', head: true })
      .eq('front', front);
    expect(error).toBeNull();
    return count;
  }

  it('writes the cards once and answers the second call with the first result', async () => {
    const key = crypto.randomUUID();

    const first = await send(key, `twice-${key}`);
    const second = await send(key, `twice-${key}`);

    expect(first.status).toBe(201);
    expect(second).toEqual(first);
    expect(await written(`twice-${key}`)).toBe(1);
  });

  it('writes once for two calls that run at the same time', async () => {
    const key = crypto.randomUUID();

    const [first, second] = await Promise.all([send(key, `race-${key}`), send(key, `race-${key}`)]);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.ids).toEqual(first.ids);
    expect(await written(`race-${key}`)).toBe(1);
  });

  it('refuses the key with other cards, and writes none of them', async () => {
    const key = crypto.randomUUID();
    await send(key, `kept-${key}`);

    const changed = await send(key, `changed-${key}`);

    expect(changed.status).toBe(409);
    expect(await written(`changed-${key}`)).toBe(0);
  });

  it('keeps the keys of one user apart from another, and the permission checks', async () => {
    const key = crypto.randomUUID();
    await send(key, `owned-${key}`);
    const session = await signInClient(other.user);

    const { data: rows } = await session.from('flashcard_batch_keys').select('key');
    const { error } = await session.rpc('bulk_create_flashcards_once', {
      p_idempotency_key: key,
      p_cards: [{ front: `intruder-${key}`, back: 'A' }],
      p_deck_ids: [deckId],
    });

    expect(rows).toEqual([]);
    expect(error?.code).toBe('42501');
    expect(await written(`intruder-${key}`)).toBe(0);
  });
});
