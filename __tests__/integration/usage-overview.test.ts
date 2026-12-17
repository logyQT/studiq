import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupFlashcardDecks, mockUser, useRealSupabase } from '#test/integration/helpers';
import { createNextRequest, createTypedServiceClient } from '#test/integration/test-utils';
import { POST as deckPost } from '@/app/(backend)/api/v1/flashcards/decks/route';
import { GET as usageGet } from '@/app/(backend)/api/v1/me/usage/route';

useRealSupabase();

interface UsageBody {
  data: Array<{ key: string; used: number; limit: number; source: string; scope: string }>;
}

async function deckRow() {
  const body = await json<UsageBody>(
    await usageGet(createNextRequest('http://localhost/api/v1/me/usage')),
  );
  const row = body.data.find((candidate) => candidate.key === 'max_decks');
  if (!row) throw new Error('no deck row');
  return row;
}

function createDeck(name: string) {
  return deckPost(
    createNextRequest('http://localhost/api/v1/flashcards/decks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  );
}

describe('GET /api/v1/me/usage (#1331)', () => {
  let student!: BeforeResult;

  beforeAll(async () => {
    student = await before({ role: 'student', decks: 3 });
  });

  afterAll(async () => {
    await cleanupFlashcardDecks(student.user.id);
  });

  it('counts the decks of the caller against the limit of the personal plan', async () => {
    mockUser({ id: student.user.id, role: 'student' });
    const { data: profile } = await createTypedServiceClient()
      .from('profiles')
      .select('personal_plan_key')
      .eq('id', student.user.id)
      .single();
    const { data: limit } = await createTypedServiceClient()
      .from('plan_limits')
      .select('limit_value')
      .eq('plan_key', profile?.personal_plan_key ?? '')
      .eq('limit_key', 'max_decks')
      .single();

    const body = await json<UsageBody>(
      await usageGet(createNextRequest('http://localhost/api/v1/me/usage')),
    );

    expect(body.data.find((row) => row.key === 'max_decks')).toMatchObject({
      used: 3,
      limit: limit?.limit_value,
      source: 'personal',
    });
    expect(body.data.filter((row) => row.scope === 'org')).toEqual([]);
  });

  it('shows the full limit when the next create is refused', async () => {
    mockUser({ id: student.user.id, role: 'student' });
    const { used, limit } = await deckRow();
    for (let index = used; index < limit; index += 1) {
      expect((await createDeck(`usage-${index}`)).status).toBe(201);
    }

    expect((await createDeck('usage-over')).status).toBe(429);
    expect(await deckRow()).toMatchObject({ used: limit, limit });
  });
});
