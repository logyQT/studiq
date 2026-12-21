import { dbRows } from '@studiq/server/lib/supabase/rows';
import { z } from '@studiq/server/lib/zod';
import type { Database } from '@studiq/server/types/database';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { mockSignedInUser, mockUser, useRealSupabase } from '#test/integration/helpers';
import { createNextRequest, createNextRequestWithParams } from '#test/integration/test-utils';
import { POST as batchPractice } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { POST as importPost } from '@/app/(backend)/api/v1/flashcards/import/csv/route';

const suiteId = crypto.randomUUID().slice(0, 8);
const TIGHT_LIMIT = 3;

interface ImportBody {
  success: boolean;
  error?: string;
  data?: { total: number; imported: number; errors: unknown[] };
}

// #888: a CSV import keeps its good rows, reports the bad ones, and respects the plan.
describe('POST /api/v1/flashcards/import/csv (#888)', () => {
  let db!: SupabaseClient<Database>;
  let student!: BeforeResult;
  let otherStudent!: BeforeResult;
  let originalPlan!: string;
  // Dedicated plans, so the shared seeded ones are never touched.
  const roomyPlan = `test-import-roomy-${suiteId}`;
  const tightPlan = `test-import-tight-${suiteId}`;

  async function assignPlan(key: string) {
    const { error } = await db
      .from('profiles')
      .update({ personal_plan_key: key })
      .eq('id', student.user.id);
    if (error) throw new Error(`[import] plan update failed: ${error.message}`);
  }

  async function importCsv(cards: unknown[]) {
    const req = createNextRequest('http://localhost/api/v1/flashcards/import/csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards, defaultDeckName: `import-${suiteId}` }),
    });
    const response = await importPost(req);
    return { status: response.status, body: await json<ImportBody>(response) };
  }

  const ownRows = <T extends 'flashcards' | 'flashcard_decks' | 'topics'>(
    table: T,
    userId: string,
  ) => db.from(table).select('*').eq('created_by', userId);

  /** Everything an import can write, as the given user now owns it. */
  async function owned(userId = student.user.id) {
    const [cards, decks, topics] = await Promise.all([
      ownRows('flashcards', userId),
      ownRows('flashcard_decks', userId),
      ownRows('topics', userId),
    ]);
    return {
      cards: dbRows(cards.data).map((c) => ('front' in c ? c.front : '')),
      decks: dbRows(decks.data).map((d) => ('name' in d ? d.name : '')),
      topics: dbRows(topics.data).map((t) => ('name' in t ? t.name : '')),
    };
  }

  async function wipe(userId = student.user.id) {
    for (const table of ['flashcards', 'flashcard_decks', 'topics'] as const) {
      const { error } = await db.from(table).delete().eq('created_by', userId);
      if (error) throw new Error(`[import] cleanup of ${table} failed: ${error.message}`);
    }
  }

  /** The student's own session, so the RPC sees a real `auth.uid()`. */
  async function studentClient() {
    const client = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } },
    );
    const { error } = await client.auth.signInWithPassword({
      email: student.email,
      password: student.user.password ?? '',
    });
    if (error) throw error;
    return client;
  }

  beforeAll(async () => {
    db = createSeedDb();
    student = await before({ role: 'student' });
    otherStudent = await before({ role: 'student' });
    const { data, error } = await db
      .from('profiles')
      .select('personal_plan_key')
      .eq('id', student.user.id)
      .single();
    if (error || !data.personal_plan_key) throw new Error('[import] no personal plan');
    originalPlan = data.personal_plan_key;

    for (const [key, limit] of [
      [roomyPlan, 1000],
      [tightPlan, TIGHT_LIMIT],
    ] as const) {
      const plan = await db.from('subscription_plans').insert({
        key,
        name: key,
        price_monthly: 0,
        currency: 'PLN',
        sort_order: 999,
        scope: 'personal',
        is_active: false,
      });
      if (plan.error) throw new Error(`[import] plan create failed: ${plan.error.message}`);
      const limits = await db
        .from('plan_limits')
        .insert({ plan_key: key, limit_key: 'max_flashcards', limit_value: limit });
      if (limits.error) throw new Error(`[import] limit create failed: ${limits.error.message}`);
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    useRealSupabase();
    mockUser(student.user);
    await wipe();
    await wipe(otherStudent.user.id);
    await assignPlan(roomyPlan);
  });

  afterAll(async () => {
    await wipe();
    await wipe(otherStudent.user.id);
    await assignPlan(originalPlan);
    await db.from('plan_limits').delete().in('plan_key', [roomyPlan, tightPlan]);
    await db.from('subscription_plans').delete().in('key', [roomyPlan, tightPlan]);
  });

  it('writes only the good rows and reports the bad ones by their number', async () => {
    const { status, body } = await importCsv([
      { front: 'q1', back: 'a1', topic: 'Kept topic' },
      { front: '', back: 'a2', topic: 'Topic of a bad row' },
      { front: '', back: '' },
      { front: 'q4', back: '   ' },
      { front: 'q5', back: 'a5' },
    ]);

    expect(status).toBe(200);
    expect(body.data).toEqual({
      total: 5,
      imported: 2,
      errors: [
        { row: 2, field: 'front', error: 'VALIDATION_REQUIRED' },
        { row: 3, field: 'front', error: 'VALIDATION_REQUIRED' },
        { row: 3, field: 'back', error: 'VALIDATION_REQUIRED' },
        { row: 4, field: 'back', error: 'VALIDATION_REQUIRED' },
      ],
    });
    const after = await owned();
    expect(after.cards.toSorted()).toEqual(['q1', 'q5']);
    expect(after.decks).toEqual([`import-${suiteId}`]);
    expect(after.topics).toEqual(['Kept topic']);
  });

  it('writes nothing at all when every row is bad', async () => {
    const { status, body } = await importCsv([
      { front: ' ', back: 'a', topic: 'Never', deck: 'Never either' },
      { front: 'q', back: '' },
    ]);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ total: 2, imported: 0 });
    expect(await owned()).toEqual({ cards: [], decks: [], topics: [] });
  });

  it('writes nothing when a late statement fails (#1516)', async () => {
    const { status } = await importCsv([
      { front: 'q1', back: 'a1', topic: 'Atomic topic', deck: 'Atomic deck' },
      // A NUL byte passes row validation but cannot reach a text column. The
      // import must leave no deck, topic or card behind.
      { front: 'q2\u0000', back: 'a2', topic: 'Atomic topic', deck: 'Atomic deck' },
    ]);

    expect(status).toBe(500);
    expect(await owned()).toEqual({ cards: [], decks: [], topics: [] });
  });

  it('takes ownership from the caller JWT, not from p_user_id (#1516)', async () => {
    const userClient = await studentClient();

    // The caller names another user; the session user must still own the rows.
    const { data, error } = await userClient.rpc('import_flashcards', {
      p_cards: [{ front: 'rls q', back: 'a', topic: 'RLS topic', deck: 'RLS deck' }],
      p_default_deck_name: 'ignored default',
      p_user_id: otherStudent.user.id,
    });

    expect(error).toBeNull();
    expect(data).toBe(1);
    const after = await owned();
    expect(after.cards).toEqual(['rls q']);
    expect(after.decks).toEqual(['RLS deck']);
    expect(after.topics).toEqual(['RLS topic']);
    expect(await owned(otherStudent.user.id)).toEqual({ cards: [], decks: [], topics: [] });
  });

  it('rolls back the topics and decks when the card insert fails (#1516)', async () => {
    const userClient = await studentClient();
    const { data: deck, error: deckError } = await db
      .from('flashcard_decks')
      .insert({ name: `rollback-deck-${suiteId}`, created_by: student.user.id })
      .select('id')
      .single();
    if (deckError) throw new Error(`[import] rollback deck failed: ${deckError.message}`);

    const { error } = await userClient.rpc('import_flashcards', {
      p_cards: [
        { front: 'rolled back', back: 'a', topic: 'Rollback topic', deck: 'Rollback deck' },
        // A JSON null has no text form: `front` reaches the insert as NULL and
        // violates the NOT NULL column after the topics and decks were written.
        { front: null, back: 'a' },
      ],
      p_deck_id: deck.id,
    });

    expect(error?.code).toBe('23502');
    expect(await owned()).toEqual({
      cards: [],
      decks: [`rollback-deck-${suiteId}`],
      topics: [],
    });
  });

  it('imports a file far longer than the dialog preview', async () => {
    const cards = Array.from({ length: 120 }, (_, i) => ({ front: `q${i}`, back: `a${i}` }));

    const { body } = await importCsv(cards);

    expect(body.data).toMatchObject({ total: 120, imported: 120 });
    expect((await owned()).cards).toHaveLength(120);
  });

  it('gives every imported card an RFC 4122 id', async () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({ front: `rfc${i}`, back: 'a' }));

    const { body } = await importCsv(cards);
    expect(body.data).toMatchObject({ imported: 20 });

    const { data } = await db.from('flashcards').select('id').eq('created_by', student.user.id);
    const ids = dbRows(data).map((row) => ('id' in row ? row.id : ''));
    expect(ids).toHaveLength(20);
    // The API validates a card id with `z.uuid()`; an id it cannot validate is a
    // card the client can never rate (the 422 in the practice batch).
    for (const id of ids) expect(z.uuid().safeParse(id).success, id).toBe(true);
  });

  it('lets the student rate the cards it just imported', async () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({ front: `round${i}`, back: 'a' }));
    await importCsv(cards);

    const { data } = await db.from('flashcards').select('id').eq('created_by', student.user.id);
    const ids = dbRows(data).map((row) => ('id' in row ? row.id : ''));

    // The user journey that failed: the practice session sends back the ids the
    // import returned, and the batch schema validates them with `z.uuid()`.
    await mockSignedInUser(student.user);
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
            confidenceLevel: 3,
            sessionId: crypto.randomUUID(),
          })),
        }),
      },
    );
    const response = await batchPractice(request, { params });

    expect(response.status).toBe(200);
    const body = await json<{ success: boolean; data: { results: unknown[] } }>(response);
    expect(body.data.results).toHaveLength(20);
  });

  it('links every card to the topic of its own row', async () => {
    const cards = Array.from({ length: 100 }, (_, i) => ({
      front: `q${i}`,
      back: `a${i}`,
      topic: `Topic ${i % 10}`,
    }));

    const { body } = await importCsv(cards);
    expect(body.data).toMatchObject({ total: 100, imported: 100 });

    const { data: topics } = await db
      .from('topics')
      .select('id, name')
      .eq('created_by', student.user.id);
    const counts = await Promise.all(
      dbRows(topics).map(async (topic) => {
        const { count } = await db
          .from('flashcard_topic_assignments')
          .select('flashcard_id', { count: 'exact', head: true })
          .eq('topic_id', topic.id);
        return { name: 'name' in topic ? topic.name : '', count };
      }),
    );

    expect(counts.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual(
      Array.from({ length: 10 }, (_, i) => ({ name: `Topic ${i}`, count: 10 })),
    );
  });

  it('refuses the whole import past max_flashcards, before writing anything', async () => {
    await assignPlan(tightPlan);
    const cards = Array.from({ length: TIGHT_LIMIT + 1 }, (_, i) => ({
      front: `q${i}`,
      back: 'a',
      topic: 'Over limit',
    }));

    const { status, body } = await importCsv(cards);

    expect(status).toBe(429);
    expect(body.error).toBe('USAGE_LIMIT_EXCEEDED');
    expect(await owned()).toEqual({ cards: [], decks: [], topics: [] });
  });

  it('counts only the rows it would write against the limit, on top of the cards owned', async () => {
    await assignPlan(tightPlan);
    const bad = { front: '', back: '' };

    const first = await importCsv([
      { front: 'q1', back: 'a' },
      { front: 'q2', back: 'a' },
      bad,
      bad,
    ]);
    const second = await importCsv([
      { front: 'q3', back: 'a' },
      { front: 'q4', back: 'a' },
    ]);
    const third = await importCsv([{ front: 'q3', back: 'a' }, bad]);

    expect([first.status, second.status, third.status]).toEqual([200, 429, 200]);
    expect((await owned()).cards.toSorted()).toEqual(['q1', 'q2', 'q3']);
  });
});
