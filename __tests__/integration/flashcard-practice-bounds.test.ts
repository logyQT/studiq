import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import { cleanupOrganizationDeep, mockSignedInUser, signInClient } from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { GET as prepareRoute } from '@/app/(backend)/api/v1/flashcards/practice/prepare/route';

/**
 * #1865 slice 1 — bounded practice card reads above the 1,000-row PostgREST cap
 * and the URL filter limit. The migration is replayed from its file (helper plus
 * both public RPCs) so a mutation in the SQL reaches the database.
 */

const MIGRATION = 'supabase/migrations/20261219220000_practice_read_scope_and_cards_page.sql';
const BASE_URL = 'http://localhost/api/v1/flashcards/practice/prepare';
const CARD_COUNT = 1005;
const INSERT_CHUNK = 500;

interface PrepareItem {
  id: string;
  front: string;
  back: string;
  createdAt: string | null;
  deckName: string | null;
  topicNames: string[];
  reviewState: Record<string, unknown> | null;
}

interface PreparePage {
  items: PrepareItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

interface PrepareBody {
  success: boolean;
  data?: PreparePage;
}

function uuidFor(index: number): string {
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function requireLocalDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      'flashcard-practice-bounds needs SUPABASE_DB_URL pointing at this checkout’s local ' +
        'Supabase. Run the suite through `bun run env:run -- bun run test:integration`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('flashcard-practice-bounds must run against the local stack');
  }
  return raw;
}

async function prepare(url: string, cookies?: Record<string, string>) {
  const response = await prepareRoute(createNextRequest(url, undefined, cookies));
  return { status: response.status, body: await json<PrepareBody>(response) };
}

describe('Flashcard practice bounds (#1865)', () => {
  let student!: BeforeResult;
  let orgAdmin!: BeforeResult;
  let foreign!: TestUserFixture;
  let orgId!: string;
  let personalDeckId!: string;
  let orgDeckId!: string;
  let topicId!: string;
  let topicName!: string;
  let personalCardIds: string[] = [];
  let unassignedCardId!: string;
  let orgCardOwnId!: string;
  let orgCardForeignId!: string;
  let foreignCardId!: string;

  beforeAll(async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(readFileSync(MIGRATION, 'utf8'));
    } finally {
      await sql.end();
    }

    student = await before({ role: 'student' });
    orgAdmin = await before({
      role: 'educator',
      org: `practice-bounds-${crypto.randomUUID().slice(0, 8)}`,
    });
    if (!orgAdmin.orgId) throw new Error('[setup] org not created');
    orgId = orgAdmin.orgId;
    foreign = await createTestUser({ role: 'student' });

    const db = createSeedDb();
    const deck = await db
      .from('flashcard_decks')
      .insert({
        name: `bounds-personal-${crypto.randomUUID().slice(0, 8)}`,
        created_by: student.user.id,
        organization_id: null,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (deck.error) throw new Error(`[setup] personal deck failed: ${deck.error.message}`);
    personalDeckId = deck.data.id;

    const orgDeck = await db
      .from('flashcard_decks')
      .insert({
        name: `bounds-org-${crypto.randomUUID().slice(0, 8)}`,
        created_by: orgAdmin.user.id,
        organization_id: orgId,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (orgDeck.error) throw new Error(`[setup] org deck failed: ${orgDeck.error.message}`);
    orgDeckId = orgDeck.data.id;

    topicName = `bounds-topic-${crypto.randomUUID().slice(0, 8)}`;
    const topic = await db
      .from('topics')
      .insert({
        name: topicName,
        created_by: student.user.id,
        organization_id: null,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (topic.error) throw new Error(`[setup] topic failed: ${topic.error.message}`);
    topicId = topic.data.id;

    personalCardIds = Array.from({ length: CARD_COUNT }, (_, index) => uuidFor(index + 1));
    const personalRows = personalCardIds.map((id, index) => ({
      id,
      front: `bounds front ${index + 1}`,
      back: `bounds back ${index + 1}`,
      created_by: student.user.id,
      organization_id: null,
      visibility: 'personal' as const,
      deck_id: personalDeckId,
    }));
    for (let offset = 0; offset < personalRows.length; offset += INSERT_CHUNK) {
      const { error } = await db
        .from('flashcards')
        .insert(personalRows.slice(offset, offset + INSERT_CHUNK));
      if (error) throw new Error(`[setup] personal cards failed: ${error.message}`);
    }
    const assignments = personalCardIds.map((flashcard_id) => ({
      flashcard_id,
      topic_id: topicId,
    }));
    for (let offset = 0; offset < assignments.length; offset += INSERT_CHUNK) {
      const { error } = await db
        .from('flashcard_topic_assignments')
        .insert(assignments.slice(offset, offset + INSERT_CHUNK));
      if (error) throw new Error(`[setup] topic assignments failed: ${error.message}`);
    }

    unassignedCardId = uuidFor(2000);
    orgCardOwnId = uuidFor(3000);
    orgCardForeignId = uuidFor(3001);
    foreignCardId = uuidFor(4000);
    const extraCards = [
      {
        id: unassignedCardId,
        front: 'bounds unassigned front',
        back: 'bounds unassigned back',
        created_by: student.user.id,
        organization_id: null,
        visibility: 'personal' as const,
        deck_id: personalDeckId,
      },
      {
        id: orgCardOwnId,
        front: 'bounds org own front',
        back: 'bounds org own back',
        created_by: student.user.id,
        organization_id: orgId,
        visibility: 'personal' as const,
        deck_id: orgDeckId,
      },
      {
        id: orgCardForeignId,
        front: 'bounds org foreign front',
        back: 'bounds org foreign back',
        created_by: foreign.id,
        organization_id: orgId,
        visibility: 'personal' as const,
        deck_id: orgDeckId,
      },
      {
        id: foreignCardId,
        front: 'bounds foreign front',
        back: 'bounds foreign back',
        created_by: foreign.id,
        organization_id: null,
        visibility: 'personal' as const,
        deck_id: personalDeckId,
      },
    ];
    const extraInsert = await db.from('flashcards').insert(extraCards);
    if (extraInsert.error)
      throw new Error(`[setup] extra cards failed: ${extraInsert.error.message}`);
    const extraAssignments = await db.from('flashcard_topic_assignments').insert([
      { flashcard_id: orgCardOwnId, topic_id: topicId },
      { flashcard_id: foreignCardId, topic_id: topicId },
    ]);
    if (extraAssignments.error) {
      throw new Error(`[setup] extra assignments failed: ${extraAssignments.error.message}`);
    }

    const reviewStates = await db.from('flashcard_review_state').insert([
      {
        user_id: student.user.id,
        flashcard_id: personalCardIds[0]!,
        easiness_factor: 2.5,
        interval_days: 10,
        interval_unit: 'minutes',
        repetitions: 1,
        next_review_at: '2026-12-25T00:00:00.000Z',
        last_reviewed_at: '2026-12-19T00:00:00.000Z',
        last_quality: 4,
        learning_state: 'learning',
        learning_step: 1,
        sm2_lapse_count: 0,
        is_leech: false,
        leech_stage: 0,
        leech_rest_until: null,
      },
      {
        user_id: foreign.id,
        flashcard_id: personalCardIds[1]!,
        easiness_factor: 9.9,
        interval_days: 99,
        interval_unit: 'days',
        repetitions: 9,
        next_review_at: '2026-12-26T00:00:00.000Z',
        last_reviewed_at: '2026-12-19T00:00:00.000Z',
        last_quality: 5,
        learning_state: 'review',
        learning_step: 0,
        sm2_lapse_count: 0,
        is_leech: false,
        leech_stage: 0,
        leech_rest_until: null,
      },
    ]);
    if (reviewStates.error)
      throw new Error(`[setup] review states failed: ${reviewStates.error.message}`);
  });

  afterAll(async () => {
    const db = createSeedDb();
    for (const deckId of [personalDeckId, orgDeckId]) {
      if (!deckId) continue;
      await db.from('flashcards').delete().eq('deck_id', deckId);
      await db.from('flashcard_decks').delete().eq('id', deckId);
    }
    if (topicId) await db.from('topics').delete().eq('id', topicId);
    if (orgId) await cleanupOrganizationDeep(orgId);
  });

  it('prepare topic filter returns every personal card above 1,000 across keyset pages', async () => {
    await mockSignedInUser(student.user);
    const personalCookies = { active_scope: 'personal' };

    const defaultPage = await prepare(`${BASE_URL}?topicIds=${topicId}`, personalCookies);
    expect(defaultPage.status, JSON.stringify(defaultPage.body)).toBe(200);
    expect(defaultPage.body.data?.items).toHaveLength(100);
    expect(defaultPage.body.data?.hasMore).toBe(true);
    expect(defaultPage.body.data?.nextCursor).toBe(defaultPage.body.data?.items.at(-1)?.id);

    const overCap = await prepare(`${BASE_URL}?topicIds=${topicId}&limit=201`, personalCookies);
    expect(overCap.status).toBe(422);

    const collected: PrepareItem[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const query = new URLSearchParams({ topicIds: topicId, limit: '200' });
      if (cursor) query.set('cursor', cursor);
      const page = await prepare(`${BASE_URL}?${query.toString()}`, personalCookies);
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      pages += 1;
      const data = page.body.data;
      if (!data) throw new Error('prepare returned no page data');
      expect(data.items.length).toBeLessThanOrEqual(200);
      if (data.hasMore) {
        expect(data.nextCursor).toBe(data.items.at(-1)?.id);
        expect(data.nextCursor).not.toBeNull();
      } else {
        expect(data.nextCursor).toBeNull();
      }
      collected.push(...data.items);
      if (!data.hasMore) break;
      cursor = data.nextCursor;
    }

    expect(pages).toBe(Math.ceil(CARD_COUNT / 200));
    const ids = collected.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(personalCardIds);
    expect(ids).not.toContain(orgCardOwnId);
    expect(ids).not.toContain(orgCardForeignId);
    expect(ids).not.toContain(foreignCardId);
    expect(ids).not.toContain(unassignedCardId);

    const first = collected.find((item) => item.id === personalCardIds[0]);
    expect(first).toMatchObject({
      front: 'bounds front 1',
      back: 'bounds back 1',
      deckName: null,
      topicNames: [topicName],
    });
    const reviewState = first?.reviewState;
    expect(typeof reviewState?.nextReviewAt).toBe('string');
    expect(typeof reviewState?.lastReviewedAt).toBe('string');
    expect(reviewState).toMatchObject({
      easinessFactor: 2.5,
      intervalValue: 10,
      intervalUnit: 'minutes',
      repetitions: 1,
      lastQuality: 4,
      learningState: 'learning',
      learningStep: 1,
      sm2LapseCount: 0,
      isLeech: false,
      leechStage: 0,
      leechRestUntil: null,
    });
    expect(Object.keys(first?.reviewState ?? {}).toSorted()).toEqual(
      [
        'easinessFactor',
        'intervalValue',
        'intervalUnit',
        'repetitions',
        'nextReviewAt',
        'lastReviewedAt',
        'lastQuality',
        'learningState',
        'learningStep',
        'sm2LapseCount',
        'isLeech',
        'leechStage',
        'leechRestUntil',
      ].toSorted(),
    );
    const second = collected.find((item) => item.id === personalCardIds[1]);
    expect(second?.reviewState).toBeNull();
  });

  it('keyset matching ids keeps order when a card is deleted before the cursor and one is inserted after it', async () => {
    const client = await signInClient(student.user);
    const baseArgs = {
      p_filter_type: 'own',
      p_organization_id: undefined,
      p_personal_only: true,
      p_deck_ids: undefined,
      p_topic_ids: [topicId],
      p_limit: 500,
    };

    const firstResult = await client.rpc('get_practice_matching_flashcard_ids', baseArgs);
    expect(firstResult.error).toBeNull();
    const first = firstResult.data ?? [];
    expect(first).toEqual(personalCardIds.slice(0, 500));

    const db = createSeedDb();
    const deletedId = first[0]!;
    const deleted = await db.from('flashcards').delete().eq('id', deletedId);
    expect(deleted.error).toBeNull();

    const newCardId = 'ffffffff-ffff-4fff-bfff-000000000001';
    const inserted = await db.from('flashcards').insert({
      id: newCardId,
      front: 'bounds new front',
      back: 'bounds new back',
      created_by: student.user.id,
      organization_id: null,
      visibility: 'personal',
      deck_id: personalDeckId,
    });
    expect(inserted.error).toBeNull();
    const assigned = await db.from('flashcard_topic_assignments').insert({
      flashcard_id: newCardId,
      topic_id: topicId,
    });
    expect(assigned.error).toBeNull();

    const secondResult = await client.rpc('get_practice_matching_flashcard_ids', {
      ...baseArgs,
      p_after_id: first.at(-1)!,
    });
    expect(secondResult.error).toBeNull();
    const second = secondResult.data ?? [];
    expect(second).toHaveLength(500);

    const thirdResult = await client.rpc('get_practice_matching_flashcard_ids', {
      ...baseArgs,
      p_after_id: second.at(-1)!,
    });
    expect(thirdResult.error).toBeNull();
    const third = thirdResult.data ?? [];
    expect(third).toHaveLength(6);
    expect(third.at(-1)).toBe(newCardId);

    const afterLast = await client.rpc('get_practice_matching_flashcard_ids', {
      ...baseArgs,
      p_after_id: third.at(-1)!,
    });
    expect(afterLast.error).toBeNull();
    expect(afterLast.data).toEqual([]);

    const collected = [...first, ...second, ...third];
    expect(new Set(collected).size).toBe(collected.length);
    expect(collected).toEqual([...collected].toSorted());
    // Page one already contained the deleted card; every other original card
    // and the card inserted after the cursor appear exactly once.
    expect(collected.toSorted()).toEqual([...personalCardIds, newCardId].toSorted());
    expect(collected).not.toContain(orgCardOwnId);
    expect(collected).not.toContain(orgCardForeignId);
    expect(collected).not.toContain(foreignCardId);
    expect(collected).not.toContain(unassignedCardId);
  });

  it('organization scope serves org cards and excludes personal cards', async () => {
    await mockSignedInUser(orgAdmin.user);
    const page = await prepare(`${BASE_URL}?limit=100`, { active_org_id: orgId });

    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const ids = page.body.data?.items.map((item) => item.id) ?? [];
    expect(ids.toSorted()).toEqual([orgCardOwnId, orgCardForeignId].toSorted());
    expect(ids).not.toContain(unassignedCardId);
    expect(ids).not.toContain(foreignCardId);
  });
});
