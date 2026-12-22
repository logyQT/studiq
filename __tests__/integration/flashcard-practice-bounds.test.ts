import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson, json } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import {
  type BeforeResult,
  before,
  createTestUser,
  type TestUserFixture,
} from '#test/helpers/test-user';
import { cleanupOrganizationDeep, mockSignedInUser, signInClient } from '#test/integration/helpers';
import {
  createNextRequest,
  createNextRequestWithParams,
  latestShippedFunction,
} from '#test/integration/test-utils';
import { GET as getStatsForCard } from '@/app/(backend)/api/v1/flashcards/[id]/practice/stats/route';
import { POST as logPractice } from '@/app/(backend)/api/v1/flashcards/[id]/practice/route';
import { POST as batchPractice } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { GET as getCardsStats } from '@/app/(backend)/api/v1/flashcards/practice/cards-stats/route';
import { GET as prepareRoute } from '@/app/(backend)/api/v1/flashcards/practice/prepare/route';
import { GET as getStatsAll } from '@/app/(backend)/api/v1/flashcards/practice/stats/route';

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

const STATS_MIGRATION_FUNCTIONS = [
  'get_practice_stats_summary',
  'get_card_stats_page',
  'get_flashcard_practice_aggregate',
].map((name) => latestShippedFunction(name));

const SUSPENDED_PREFIX = '10000000-0000-4000-8000-';
const FREE_PREFIX = '20000000-0000-4000-8000-';
const ORG_PREFIX = '30000000-0000-4000-8000-';
const PERSONAL_PREFIX = '40000000-0000-4000-8000-';
const STUDENT_ORG_PREFIX = '90000000-0000-4000-8000-';

function prefixedUuid(prefix: string, index: number): string {
  return `${prefix}${index.toString(16).padStart(12, '0')}`;
}

const SUSPENDED_CARD_COUNT = 1001;
const FREE_DECK_CARD_COUNT = 1006;
const FREE_SUSPENDED_COUNT = 1005;
const ORG_CARD_COUNT = 1005;
const ORG_REVIEWED_COUNT = 1001;
const ORG_PRACTICE_COUNT = 1050;
const COLLEAGUE_PRACTICE_COUNT = 50;

interface StatsSummary {
  totalPracticed: number;
  totalDue: number;
  totalCardsReviewed: number;
  averageEasinessFactor: number;
}

interface StatsBody {
  success: boolean;
  data?: StatsSummary;
}

interface CardStatsItem {
  id: string;
  front: string;
  back: string;
  state: string;
  totalAttempts: number;
  correctRate: number;
  mistakeCount: number;
  suspended: boolean;
  isLeech: boolean;
  intervalValue: number | null;
  intervalUnit: string | null;
}

interface CardsStatsBody {
  success: boolean;
  data?: {
    items: CardStatsItem[];
    nextCursor: string | null;
    hasMore: boolean;
  };
}

interface CardStatsDetailBody {
  success: boolean;
  data?: {
    totalAttempts: number;
    correctRate: number;
    averageResponseTimeMs: number;
    mistakeCount: number;
    reviewState: Record<string, unknown> | null;
  };
}

function pastIso(): string {
  return new Date(Date.now() - 3_600_000).toISOString();
}

function futureIso(): string {
  return new Date(Date.now() + 86_400_000).toISOString();
}

async function insertChunks<T>(
  rows: T[],
  insert: (chunk: T[]) => PromiseLike<{ error: { message: string } | null }>,
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK) {
    const { error } = await insert(rows.slice(offset, offset + INSERT_CHUNK));
    if (error) throw new Error(`[setup] insert failed: ${error.message}`);
  }
}

function reviewStateRow(
  userId: string,
  flashcardId: string,
  options: { easinessFactor: number; due: boolean; learningState?: string },
) {
  return {
    user_id: userId,
    flashcard_id: flashcardId,
    easiness_factor: options.easinessFactor,
    interval_days: 1,
    interval_unit: 'days',
    repetitions: 1,
    next_review_at: options.due ? pastIso() : futureIso(),
    last_reviewed_at: pastIso(),
    last_quality: 4,
    learning_state: options.learningState ?? 'review',
    learning_step: 0,
    sm2_lapse_count: 0,
    is_leech: false,
    leech_stage: 0,
    leech_rest_until: null,
  };
}

function practiceRow(
  userId: string,
  flashcardId: string,
  wasCorrect: boolean,
  responseTimeMs = 2000,
) {
  return {
    user_id: userId,
    flashcard_id: flashcardId,
    was_correct: wasCorrect,
    response_time_ms: responseTimeMs,
  };
}

function cardRow(
  id: string,
  deckId: string,
  createdBy: string,
  organizationId: string | null,
  front: string,
) {
  return {
    id,
    front,
    back: `${front} back`,
    created_by: createdBy,
    organization_id: organizationId,
    visibility: 'personal' as const,
    deck_id: deckId,
  };
}

async function stats(cookies?: Record<string, string>) {
  const response = await getStatsAll(
    createNextRequest('http://localhost/api/v1/flashcards/practice/stats', undefined, cookies),
  );
  return { status: response.status, body: await json<StatsBody>(response) };
}

async function cardsStats(query: string, cookies?: Record<string, string>) {
  const response = await getCardsStats(
    createNextRequest(
      `http://localhost/api/v1/flashcards/practice/cards-stats?${query}`,
      undefined,
      cookies,
    ),
  );
  return { status: response.status, body: await json<CardsStatsBody>(response) };
}

describe('Flashcard practice stats bounds (#1865 slice 2)', () => {
  let student!: TestUserFixture;
  let orgAdmin!: BeforeResult;
  let colleague!: TestUserFixture;
  let foreign!: TestUserFixture;
  let orgId!: string;

  let suspendedDeckId!: string;
  let freeDeckId!: string;
  let studentOrgDeckId!: string;
  let orgDeckId!: string;
  let personalDeckId!: string;

  const suspendedCardIds = Array.from({ length: SUSPENDED_CARD_COUNT }, (_, index) =>
    prefixedUuid(SUSPENDED_PREFIX, index + 1),
  );
  const freeCardIds = Array.from({ length: FREE_DECK_CARD_COUNT }, (_, index) =>
    prefixedUuid(FREE_PREFIX, index + 1),
  );
  const orgCardIds = Array.from({ length: ORG_CARD_COUNT }, (_, index) =>
    prefixedUuid(ORG_PREFIX, index + 1),
  );
  const personalCardId = prefixedUuid(PERSONAL_PREFIX, 1);
  const studentOrgCardId = prefixedUuid(STUDENT_ORG_PREFIX, 1);

  beforeAll(async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      for (const body of STATS_MIGRATION_FUNCTIONS) {
        await sql.unsafe(body);
      }
    } finally {
      await sql.end();
    }

    student = await createTestUser({ role: 'student' });
    foreign = await createTestUser({ role: 'student' });
    orgAdmin = await before({
      role: 'educator',
      org: `stats-bounds-${crypto.randomUUID().slice(0, 8)}`,
      members: { count: 1 },
    });
    if (!orgAdmin.orgId) throw new Error('[setup] org not created');
    orgId = orgAdmin.orgId;
    colleague = orgAdmin.memberUsers[0]!;
    const db = createSeedDb();

    const insertDeck = async (
      name: string,
      createdBy: string,
      organizationId: string | null,
      visibility: 'personal' | 'group' = 'personal',
    ): Promise<string> => {
      const { data, error } = await db
        .from('flashcard_decks')
        .insert({ name, created_by: createdBy, organization_id: organizationId, visibility })
        .select('id')
        .single();
      if (error) throw new Error(`[setup] deck ${name} failed: ${error.message}`);
      return data.id;
    };

    suspendedDeckId = await insertDeck(
      `stats-bounds-suspended-${crypto.randomUUID().slice(0, 8)}`,
      student.id,
      null,
    );
    freeDeckId = await insertDeck(
      `stats-bounds-free-${crypto.randomUUID().slice(0, 8)}`,
      student.id,
      null,
    );
    studentOrgDeckId = await insertDeck(
      `stats-bounds-student-org-${crypto.randomUUID().slice(0, 8)}`,
      student.id,
      orgId,
    );
    orgDeckId = await insertDeck(
      `stats-bounds-org-${crypto.randomUUID().slice(0, 8)}`,
      orgAdmin.user.id,
      orgId,
    );
    personalDeckId = await insertDeck(
      `stats-bounds-personal-${crypto.randomUUID().slice(0, 8)}`,
      orgAdmin.user.id,
      null,
    );

    await insertChunks(suspendedCardIds, (chunk) =>
      db
        .from('flashcards')
        .insert(
          chunk.map((id, index) =>
            cardRow(id, suspendedDeckId, student.id, null, `suspended ${index}`),
          ),
        ),
    );
    await insertChunks(freeCardIds, (chunk) =>
      db
        .from('flashcards')
        .insert(
          chunk.map((id, index) => cardRow(id, freeDeckId, student.id, null, `free ${index}`)),
        ),
    );
    await insertChunks(orgCardIds, (chunk) =>
      db
        .from('flashcards')
        .insert(
          chunk.map((id, index) => cardRow(id, orgDeckId, orgAdmin.user.id, orgId, `org ${index}`)),
        ),
    );
    await db
      .from('flashcards')
      .insert(cardRow(personalCardId, personalDeckId, orgAdmin.user.id, null, 'personal extra'));
    await db
      .from('flashcards')
      .insert(cardRow(studentOrgCardId, studentOrgDeckId, student.id, orgId, 'student org card'));

    const suspendedDeck = await db
      .from('suspended_decks')
      .insert({ user_id: student.id, deck_id: suspendedDeckId });
    if (suspendedDeck.error)
      throw new Error(`[setup] suspended deck failed: ${suspendedDeck.error.message}`);

    const suspendedCards = await db.from('suspended_cards').insert(
      freeCardIds.slice(0, FREE_SUSPENDED_COUNT).map((flashcard_id) => ({
        user_id: student.id,
        flashcard_id,
        reason: 'manual' as const,
      })),
    );
    if (suspendedCards.error) {
      throw new Error(`[setup] suspended cards failed: ${suspendedCards.error.message}`);
    }
    const suspendedDeckCard = await db.from('suspended_cards').insert({
      user_id: student.id,
      flashcard_id: suspendedCardIds[0]!,
      reason: 'manual',
    });
    if (suspendedDeckCard.error) {
      throw new Error(`[setup] suspended deck card failed: ${suspendedDeckCard.error.message}`);
    }

    await db
      .from('flashcard_practice')
      .insert([
        practiceRow(student.id, suspendedCardIds[0]!, true, 100),
        practiceRow(student.id, freeCardIds[0]!, true, 100),
        practiceRow(student.id, studentOrgCardId, true, 100),
      ]);
    await db
      .from('flashcard_review_state')
      .insert([
        reviewStateRow(student.id, suspendedCardIds[0]!, { easinessFactor: 4, due: true }),
        reviewStateRow(student.id, freeCardIds[0]!, { easinessFactor: 2.5, due: true }),
        reviewStateRow(student.id, studentOrgCardId, { easinessFactor: 4, due: true }),
      ]);

    const orgReviewStates = orgCardIds.slice(0, ORG_REVIEWED_COUNT).map((flashcardId, index) =>
      reviewStateRow(orgAdmin.user.id, flashcardId, {
        easinessFactor: index === ORG_REVIEWED_COUNT - 1 ? 10 : 2.5,
        due: index < 600,
      }),
    );
    await insertChunks(orgReviewStates, (chunk) => db.from('flashcard_review_state').insert(chunk));
    await db
      .from('flashcard_review_state')
      .insert(reviewStateRow(orgAdmin.user.id, personalCardId, { easinessFactor: 2.5, due: true }));

    const orgPracticeRows = Array.from({ length: ORG_PRACTICE_COUNT }, (_, index) =>
      practiceRow(orgAdmin.user.id, orgCardIds[0]!, index < 700, 2000),
    );
    await insertChunks(orgPracticeRows, (chunk) => db.from('flashcard_practice').insert(chunk));
    await db
      .from('flashcard_practice')
      .insert(practiceRow(orgAdmin.user.id, personalCardId, true, 1000));
    const colleagueRows = Array.from({ length: COLLEAGUE_PRACTICE_COUNT }, () =>
      practiceRow(colleague.id, orgCardIds[0]!, true, 500),
    );
    await insertChunks(colleagueRows, (chunk) => db.from('flashcard_practice').insert(chunk));

    // Make sure the colleague is not accidentally the same fixture as any other user.
    expect(colleague.id).not.toBe(orgAdmin.user.id);
  });

  afterAll(async () => {
    const db = createSeedDb();
    for (const deckId of [
      suspendedDeckId,
      freeDeckId,
      studentOrgDeckId,
      orgDeckId,
      personalDeckId,
    ]) {
      if (!deckId) continue;
      await db.from('flashcards').delete().eq('deck_id', deckId);
      await db.from('flashcard_decks').delete().eq('id', deckId);
    }
    for (const userId of [student.id, orgAdmin.user.id, colleague.id, foreign.id]) {
      await db.from('flashcard_practice').delete().eq('user_id', userId);
      await db.from('flashcard_review_state').delete().eq('user_id', userId);
      await db.from('suspended_cards').delete().eq('user_id', userId);
      await db.from('suspended_decks').delete().eq('user_id', userId);
    }
    if (orgId) await cleanupOrganizationDeep(orgId);
  });

  it('excludes a 1,001-card suspended deck from stats and card stats without a 500', async () => {
    await mockSignedInUser(student);

    const statsResult = await stats();
    expect(statsResult.status, JSON.stringify(statsResult.body)).toBe(200);
    expect(statsResult.body.data).toEqual({
      totalPracticed: 1,
      totalDue: 1,
      totalCardsReviewed: 1,
      averageEasinessFactor: 2.5,
    });

    const page = await cardsStats('limit=100');
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const items = page.body.data?.items ?? [];
    expect(items).toHaveLength(100);
    expect(items.map((item) => item.id)).toEqual(freeCardIds.slice(0, 100));
    expect(items.some((item) => suspendedCardIds.includes(item.id))).toBe(false);
    expect(page.body.data?.hasMore).toBe(true);
    expect(page.body.data?.nextCursor).toBe(freeCardIds[99]);
    expect(items[0]).toMatchObject({
      id: freeCardIds[0],
      state: 'review',
      totalAttempts: 1,
      correctRate: 100,
      mistakeCount: 0,
      suspended: true,
    });
  });

  it('pages the suspended state above 1,000 rows and keeps a card-suspended non-deck card', async () => {
    await mockSignedInUser(student);

    const collected: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const query = new URLSearchParams({ state: 'suspended', limit: '100' });
      if (cursor) query.set('cursor', cursor);
      const page = await cardsStats(query.toString());
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      pages += 1;
      const data = page.body.data;
      if (!data) throw new Error('cards-stats returned no page data');
      expect(data.items.length).toBeLessThanOrEqual(100);
      expect(data.items.every((item) => item.suspended)).toBe(true);
      collected.push(...data.items.map((item) => item.id));
      if (!data.hasMore) {
        expect(data.nextCursor).toBeNull();
        break;
      }
      expect(data.nextCursor).toBe(data.items.at(-1)?.id);
      cursor = data.nextCursor;
    }

    expect(pages).toBe(Math.ceil(FREE_SUSPENDED_COUNT / 100));
    expect(collected).toHaveLength(FREE_SUSPENDED_COUNT);
    expect(new Set(collected).size).toBe(collected.length);
    expect(collected).toEqual(freeCardIds.slice(0, FREE_SUSPENDED_COUNT));
    expect(collected).not.toContain(suspendedCardIds[0]);
    expect(collected).not.toContain(freeCardIds[FREE_SUSPENDED_COUNT]);
  });

  it('filters a non-suspended state after the page and keeps the raw page cursor', async () => {
    await mockSignedInUser(student);

    const page = await cardsStats('state=new&limit=100');
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.data?.items.map((item) => item.id)).toEqual(freeCardIds.slice(1, 100));
    expect(page.body.data?.hasMore).toBe(true);
    expect(page.body.data?.nextCursor).toBe(freeCardIds[99]);
  });

  it('aggregates getStatsAll above 1,000 rows with the legacy user-wide scope', async () => {
    await mockSignedInUser(orgAdmin.user);

    const result = await stats({ active_org_id: orgId });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body.data).toEqual({
      totalPracticed: ORG_PRACTICE_COUNT + 1,
      totalDue: 600 + 1,
      totalCardsReviewed: ORG_REVIEWED_COUNT + 1,
      averageEasinessFactor: 2.51,
    });
  });

  it('keeps the personal-only partition above 1,000 rows', async () => {
    await mockSignedInUser(orgAdmin.user);

    const personal = await stats();
    expect(personal.status, JSON.stringify(personal.body)).toBe(200);
    expect(personal.body.data).toEqual({
      totalPracticed: 1,
      totalDue: 1,
      totalCardsReviewed: 1,
      averageEasinessFactor: 2.5,
    });

    const client = await signInClient(orgAdmin.user);
    const rpcResult = await client.rpc('get_practice_stats_summary', { p_personal_only: true });
    expect(rpcResult.error).toBeNull();
    expect(rpcResult.data).toEqual({
      totalPracticed: 1,
      totalDue: 1,
      totalCardsReviewed: 1,
      averageEasinessFactor: 2.5,
    });
  });

  it('aggregates per-card practice above 1,000 rows in cards-stats', async () => {
    await mockSignedInUser(orgAdmin.user);

    const page = await cardsStats('limit=100', { active_org_id: orgId });
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    const item = page.body.data?.items.find((row) => row.id === orgCardIds[0]);
    expect(item).toMatchObject({
      id: orgCardIds[0],
      state: 'review',
      totalAttempts: ORG_PRACTICE_COUNT,
      correctRate: 67,
      mistakeCount: 350,
      suspended: false,
      isLeech: false,
      intervalValue: 1,
      intervalUnit: 'days',
    });
  });

  it('aggregates getStatsForFlashcard above 1,000 attempts and keeps foreign cards at 404', async () => {
    await mockSignedInUser(orgAdmin.user);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/flashcards/${orgCardIds[0]}/practice/stats`,
      { id: orgCardIds[0]! },
      undefined,
      { active_org_id: orgId },
    );
    const response = await getStatsForCard(request, { params });
    const body = await json<CardStatsDetailBody>(response);
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.data).toMatchObject({
      totalAttempts: ORG_PRACTICE_COUNT,
      correctRate: 67,
      averageResponseTimeMs: 2000,
      mistakeCount: 350,
    });
    expect(body.data?.reviewState).not.toBeNull();

    await mockSignedInUser(student);
    const foreignRequest = createNextRequestWithParams(
      `http://localhost/api/v1/flashcards/${orgCardIds[0]}/practice/stats`,
      { id: orgCardIds[0]! },
      undefined,
      { active_org_id: orgId },
    );
    const foreignResponse = await getStatsForCard(foreignRequest.request, {
      params: foreignRequest.params,
    });
    expect(foreignResponse.status).toBe(404);
  });

  it('keeps direct RPC calls bounded by the actor and RLS across tenants', async () => {
    const orgClient = await signInClient(orgAdmin.user);
    const otherOrgId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const crossOrg = await orgClient.rpc('get_card_stats_page', {
      p_filter_type: 'organization',
      p_organization_id: otherOrgId,
      p_personal_only: false,
      p_limit: 100,
    });
    expect(crossOrg.error).toBeNull();
    expect(crossOrg.data).toEqual({ items: [], hasMore: false });

    const foreignClient = await signInClient(foreign);
    const aggregate = await foreignClient.rpc('get_flashcard_practice_aggregate', {
      p_flashcard_id: orgCardIds[0]!,
    });
    expect(aggregate.error).toBeNull();
    expect(aggregate.data).toEqual({
      totalAttempts: 0,
      correctAttempts: 0,
      responseTimeMsSum: 0,
    });

    const foreignSummary = await foreignClient.rpc('get_practice_stats_summary', {
      p_personal_only: false,
    });
    expect(foreignSummary.error).toBeNull();
    expect(foreignSummary.data).toEqual({
      totalPracticed: 0,
      totalDue: 0,
      totalCardsReviewed: 0,
      averageEasinessFactor: 0,
    });

    const foreignPage = await foreignClient.rpc('get_card_stats_page', {
      p_filter_type: 'organization',
      p_organization_id: orgId,
      p_personal_only: false,
      p_limit: 100,
    });
    expect(foreignPage.error).toBeNull();
    expect(foreignPage.data).toEqual({ items: [], hasMore: false });
  });
});

interface BatchResponse {
  success?: boolean;
  data?: { success: boolean; results: Array<Record<string, unknown>> };
  error?: string;
}

const BATCH_MIGRATION = 'supabase/migrations/20261222000000_practice_batch_write_rpc.sql';

async function seedCards(
  user: TestUserFixture,
  deckId: string,
  ids: readonly string[],
  label: string,
  organizationId: string | null = null,
): Promise<void> {
  const rows = ids.map((id, index) => ({
    id,
    front: `${label} ${index + 1}`,
    back: `${label} back ${index + 1}`,
    created_by: user.id,
    organization_id: organizationId,
    visibility: 'personal' as const,
    deck_id: deckId,
  }));
  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK) {
    const { error } = await createSeedDb()
      .from('flashcards')
      .insert(rows.slice(offset, offset + INSERT_CHUNK));
    if (error) throw new Error(`[setup] cards failed: ${error.message}`);
  }
}
function stateRow(
  userId: string,
  flashcardId: string,
  overrides: {
    easiness_factor?: number;
    interval_days?: number;
    repetitions?: number;
    next_review_at?: string;
    learning_state?: string;
    sm2_lapse_count?: number;
    is_leech?: boolean;
    leech_stage?: number;
    leech_rest_until?: string | null;
  } = {},
) {
  return {
    user_id: userId,
    flashcard_id: flashcardId,
    easiness_factor: 2.5,
    interval_days: 10,
    interval_unit: 'days',
    repetitions: 1,
    next_review_at: '2099-01-01T00:00:00.000Z',
    last_reviewed_at: '2026-01-01T00:00:00.000Z',
    last_quality: 4,
    learning_state: 'review',
    learning_step: 0,
    sm2_lapse_count: 0,
    is_leech: false,
    leech_stage: 0,
    leech_rest_until: null,
    ...overrides,
  };
}
async function countRows(
  table: 'flashcard_practice' | 'flashcard_review_state' | 'suspended_cards',
  userId: string,
  cardIds: readonly string[],
): Promise<number> {
  const { count, error } = await createSeedDb()
    .from(table)
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .in('flashcard_id', [...cardIds]);
  if (error) throw new Error(`count ${table} failed: ${error.message}`);
  return count ?? 0;
}
async function postBatch(body: unknown) {
  const { request, params } = createNextRequestWithParams(
    'http://localhost/api/v1/flashcards/batch/practice',
    { action: 'practice' },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const response = await batchPractice(request, { params });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: response.status, body: asJson<BatchResponse | null>(parsed), text };
}

async function insertReviewStates(rows: ReturnType<typeof stateRow>[]): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK) {
    const { error } = await createSeedDb()
      .from('flashcard_review_state')
      .insert(rows.slice(offset, offset + INSERT_CHUNK));
    if (error) throw new Error(`[setup] review states failed: ${error.message}`);
  }
}

async function postLogConfidence4(flashcardId: string) {
  const { request, params } = createNextRequestWithParams(
    `http://localhost/api/v1/flashcards/${flashcardId}/practice`,
    { id: flashcardId },
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wasCorrect: true, confidenceLevel: 4 }),
    },
  );
  return logPractice(request, { params });
}

async function nextReviewAtFor(userId: string, cardId: string): Promise<string> {
  const { data, error } = await createSeedDb()
    .from('flashcard_review_state')
    .select('next_review_at')
    .eq('user_id', userId)
    .eq('flashcard_id', cardId)
    .maybeSingle();
  if (error) throw new Error(`read dropped parity state failed: ${error.message}`);
  if (!data) throw new Error(`missing review state for ${cardId}`);
  return data.next_review_at;
}

describe('Flashcard practice batch bounds (#1865 slice 3)', () => {
  let baseUser!: TestUserFixture;
  let foreignUser!: TestUserFixture;
  let isolatedUser!: TestUserFixture;
  let orgId!: string;
  const userIds: string[] = [];
  const deckIds: string[] = [];

  beforeAll(async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(readFileSync(BATCH_MIGRATION, 'utf8'));
    } finally {
      await sql.end();
    }

    baseUser = await createTestUser({ role: 'student' });
    foreignUser = await createTestUser({ role: 'student' });
    isolatedUser = await createTestUser({ role: 'student' });
    userIds.push(baseUser.id, foreignUser.id, isolatedUser.id);
    const orgAdmin = await before({
      role: 'educator',
      org: `batch-bounds-${crypto.randomUUID().slice(0, 8)}`,
    });
    if (!orgAdmin.orgId) throw new Error('[setup] org not created');
    orgId = orgAdmin.orgId;
  });

  afterAll(async () => {
    const db = createSeedDb();
    for (const userId of userIds) {
      await db.from('suspended_cards').delete().eq('user_id', userId);
      await db.from('flashcard_review_state').delete().eq('user_id', userId);
      await db.from('flashcard_practice').delete().eq('user_id', userId);
      await db.from('user_study_settings').delete().eq('user_id', userId);
    }
    for (const deckId of deckIds) {
      await db.from('flashcards').delete().eq('deck_id', deckId);
      await db.from('flashcard_decks').delete().eq('id', deckId);
    }
    if (orgId) await cleanupOrganizationDeep(orgId);
  });

  async function ensureDeck(user: TestUserFixture, label: string): Promise<string> {
    const deck = await createSeedDb()
      .from('flashcard_decks')
      .insert({
        name: `batch-bounds-${label}-${crypto.randomUUID().slice(0, 8)}`,
        created_by: user.id,
        organization_id: null,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (deck.error) throw new Error(`[setup] deck failed: ${deck.error.message}`);
    deckIds.push(deck.data.id);
    return deck.data.id;
  }

  it('writes a 100-item batch atomically: practice rows, review states and the new-card counter', async () => {
    const deckId = await ensureDeck(baseUser, 'hundred');
    const ids = Array.from({ length: 100 }, (_, index) =>
      prefixedUuid('a1000000-0000-4000-8000-', index + 1),
    );
    await seedCards(baseUser, deckId, ids, 'hundred');
    await createSeedDb().from('user_study_settings').delete().eq('user_id', baseUser.id);

    await mockSignedInUser(baseUser);
    const result = await postBatch({
      mode: 'review',
      items: ids.map((flashcardId) => ({ flashcardId, wasCorrect: true, confidenceLevel: 3 })),
    });

    expect(result.status, result.text).toBe(200);
    expect(result.body?.data?.results).toHaveLength(100);
    expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(100);
    expect(await countRows('flashcard_review_state', baseUser.id, ids)).toBe(100);
    const { data: settings } = await createSeedDb()
      .from('user_study_settings')
      .select('new_cards_introduced')
      .eq('user_id', baseUser.id)
      .maybeSingle();
    expect(settings?.new_cards_introduced).toBe(100);
  });

  it('rolls the whole batch back on a forced error and a retry writes once', async () => {
    const deckId = await ensureDeck(baseUser, 'rollback');
    const ids = [1, 2, 3].map((index) => prefixedUuid('a2000000-0000-4000-8000-', index));
    await seedCards(baseUser, deckId, ids, 'rollback');
    const failingId = ids[1]!;
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });

    try {
      await sql.unsafe(`
        CREATE OR REPLACE FUNCTION public._test_fail_batch_state()
        RETURNS trigger
        LANGUAGE plpgsql
        AS $fn$
        BEGIN
          IF NEW.flashcard_id = '${failingId}'::uuid THEN
            RAISE EXCEPTION 'forced batch failure';
          END IF;
          RETURN NEW;
        END;
        $fn$;
      `);
      await sql.unsafe(
        'DROP TRIGGER IF EXISTS _test_fail_batch_state ON public.flashcard_review_state',
      );
      await sql.unsafe(`
        CREATE TRIGGER _test_fail_batch_state
        BEFORE INSERT OR UPDATE ON public.flashcard_review_state
        FOR EACH ROW EXECUTE FUNCTION public._test_fail_batch_state();
      `);

      await mockSignedInUser(baseUser);
      const first = await postBatch({
        mode: 'review',
        items: ids.map((flashcardId) => ({ flashcardId, wasCorrect: true, confidenceLevel: 3 })),
      });

      expect(first.status).toBeGreaterThanOrEqual(400);
      expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(0);
      expect(await countRows('flashcard_review_state', baseUser.id, ids)).toBe(0);

      await sql.unsafe(
        'DROP TRIGGER IF EXISTS _test_fail_batch_state ON public.flashcard_review_state',
      );
      await sql.unsafe('DROP FUNCTION IF EXISTS public._test_fail_batch_state()');

      const retry = await postBatch({
        mode: 'review',
        items: ids.map((flashcardId) => ({ flashcardId, wasCorrect: true, confidenceLevel: 3 })),
      });

      expect(retry.status, retry.text).toBe(200);
      expect(retry.body?.data?.results).toHaveLength(3);
      expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(3);
      expect(await countRows('flashcard_review_state', baseUser.id, ids)).toBe(3);
      for (const id of ids) {
        expect(await countRows('flashcard_practice', baseUser.id, [id])).toBe(1);
        expect(await countRows('flashcard_review_state', baseUser.id, [id])).toBe(1);
      }
    } finally {
      await sql.unsafe(
        'DROP TRIGGER IF EXISTS _test_fail_batch_state ON public.flashcard_review_state',
      );
      await sql.unsafe('DROP FUNCTION IF EXISTS public._test_fail_batch_state()');
      await sql.end();
    }
  });

  it('refuses 101 items with 422 and the SQL RPC enforces the 100-item cap', async () => {
    const ids = Array.from({ length: 101 }, (_, index) =>
      prefixedUuid('a3000000-0000-4000-8000-', index + 1),
    );
    await mockSignedInUser(baseUser);

    const refused = await postBatch({
      mode: 'review',
      items: ids.map((flashcardId) => ({ flashcardId, wasCorrect: true, confidenceLevel: 3 })),
    });

    expect(refused.status).toBe(422);
    expect(refused.body?.success).toBe(false);
    expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(0);
    expect(await countRows('flashcard_review_state', baseUser.id, ids)).toBe(0);

    const client = await signInClient(baseUser);
    const tooManyPractice = await client.rpc('save_practice_batch', {
      p_practice: ids.map((flashcard_id) => ({
        flashcard_id,
        was_correct: true,
        confidence_level: 3,
        session_id: null,
      })),
      p_states: [],
      p_filter_type: 'own',
      p_personal_only: true,
    });
    expect(tooManyPractice.error).not.toBeNull();
    expect(tooManyPractice.error?.message ?? '').toContain('exceeds 100');

    const tooManyStates = await client.rpc('save_practice_batch', {
      p_practice: [],
      p_states: ids.map((flashcard_id) => stateRow(baseUser.id, flashcard_id)),
      p_filter_type: 'own',
      p_personal_only: true,
    });
    expect(tooManyStates.error).not.toBeNull();
    expect(tooManyStates.error?.message ?? '').toContain('exceeds 100');
  });

  it('rejects a null actor in save_practice_batch', async () => {
    const { error } = await createSeedDb().rpc('save_practice_batch', {
      p_practice: [],
      p_states: [],
      p_filter_type: 'own',
      p_personal_only: false,
    });

    expect(error).not.toBeNull();
    expect(error?.message ?? '').toContain('authenticated caller');
  });

  it('keeps cram a zero-write success', async () => {
    const deckId = await ensureDeck(baseUser, 'cram');
    const ids = [prefixedUuid('a4000000-0000-4000-8000-', 1)];
    await seedCards(baseUser, deckId, ids, 'cram');
    await mockSignedInUser(baseUser);

    const result = await postBatch({
      mode: 'cram',
      items: [{ flashcardId: ids[0]!, wasCorrect: true, confidenceLevel: 3 }],
    });

    expect(result.status, result.text).toBe(200);
    expect(result.body?.data).toEqual({ success: true, results: [] });
    expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(0);
    expect(await countRows('flashcard_review_state', baseUser.id, ids)).toBe(0);
  });

  it('creates the stage-3 leech suspension in the same atomic save', async () => {
    const deckId = await ensureDeck(baseUser, 'leech');
    const ids = [prefixedUuid('a5000000-0000-4000-8000-', 1)];
    const cardId = ids[0]!;
    await seedCards(baseUser, deckId, ids, 'leech');
    await insertReviewStates([
      stateRow(baseUser.id, cardId, {
        sm2_lapse_count: 9,
        is_leech: true,
        leech_stage: 2,
        leech_rest_until: '2027-01-01T00:00:00.000Z',
      }),
    ]);
    await mockSignedInUser(baseUser);

    const result = await postBatch({
      mode: 'review',
      items: [{ flashcardId: cardId, wasCorrect: false, confidenceLevel: 1 }],
    });

    expect(result.status, result.text).toBe(200);
    expect(result.body?.data?.results).toHaveLength(1);
    expect(result.body?.data?.results[0]).toMatchObject({
      flashcardId: cardId,
      isLeech: true,
      leechStage: 3,
      leechRestUntil: null,
      suspended: true,
    });
    expect(await countRows('flashcard_practice', baseUser.id, ids)).toBe(1);
    expect(await countRows('suspended_cards', baseUser.id, ids)).toBe(1);
    const { data: state } = await createSeedDb()
      .from('flashcard_review_state')
      .select('leech_stage, leech_rest_until, sm2_lapse_count, is_leech')
      .eq('user_id', baseUser.id)
      .eq('flashcard_id', cardId)
      .maybeSingle();
    expect(state).toMatchObject({
      leech_stage: 3,
      leech_rest_until: null,
      sm2_lapse_count: 10,
      is_leech: true,
    });
    const { data: suspension } = await createSeedDb()
      .from('suspended_cards')
      .select('reason')
      .eq('user_id', baseUser.id)
      .eq('flashcard_id', cardId)
      .maybeSingle();
    expect(suspension?.reason).toBe('leech');
  });

  it('drops foreign cards exactly like missing ones and keeps cross-tenant writes empty', async () => {
    const ownDeck = await ensureDeck(baseUser, 'own');
    const foreignDeck = await ensureDeck(foreignUser, 'foreign');
    const ownId = prefixedUuid('a6000000-0000-4000-8000-', 1);
    const foreignCardId = prefixedUuid('a6000000-0000-4000-8000-', 2);
    const missingId = prefixedUuid('a6000000-0000-4000-8000-', 3);
    const orgOwnedCardId = prefixedUuid('a6000000-0000-4000-8000-', 4);
    await seedCards(baseUser, ownDeck, [ownId], 'own');
    await seedCards(baseUser, ownDeck, [orgOwnedCardId], 'org own', orgId);
    await seedCards(foreignUser, foreignDeck, [foreignCardId], 'foreign');

    await mockSignedInUser(baseUser);
    const result = await postBatch({
      mode: 'review',
      items: [ownId, foreignCardId, orgOwnedCardId, missingId].map((flashcardId) => ({
        flashcardId,
        wasCorrect: true,
        confidenceLevel: 3,
      })),
    });

    expect(result.status, result.text).toBe(200);
    expect(result.body?.data?.results.map((row) => row.flashcardId)).toEqual([ownId]);
    expect(await countRows('flashcard_practice', baseUser.id, [ownId])).toBe(1);
    expect(await countRows('flashcard_review_state', baseUser.id, [ownId])).toBe(1);
    expect(
      await countRows('flashcard_practice', baseUser.id, [
        foreignCardId,
        orgOwnedCardId,
        missingId,
      ]),
    ).toBe(0);
    expect(
      await countRows('flashcard_review_state', baseUser.id, [
        foreignCardId,
        orgOwnedCardId,
        missingId,
      ]),
    ).toBe(0);

    const foreignClient = await signInClient(foreignUser);
    const crossTenant = await foreignClient.rpc('save_practice_batch', {
      p_practice: [
        {
          flashcard_id: ownId,
          was_correct: true,
          confidence_level: 3,
          session_id: null,
        },
      ],
      p_states: [stateRow(foreignUser.id, ownId)],
      p_filter_type: 'any',
      p_personal_only: false,
    });
    expect(crossTenant.error).toBeNull();
    expect(crossTenant.data).toEqual({ results: [] });
    expect(await countRows('flashcard_practice', baseUser.id, [ownId])).toBe(1);
    expect(await countRows('flashcard_review_state', baseUser.id, [ownId])).toBe(1);
    expect(await countRows('flashcard_practice', foreignUser.id, [ownId])).toBe(0);
  });

  it('matches sequential log load-balance dates for a same-batch write order', async () => {
    const logUser = await createTestUser({ role: 'student' });
    const batchUser = await createTestUser({ role: 'student' });
    userIds.push(logUser.id, batchUser.id);

    const naturalBase = new Date();
    naturalBase.setDate(naturalBase.getDate() + 100);
    naturalBase.setHours(0, 0, 0, 0);
    const nextDay = new Date(naturalBase);
    nextDay.setDate(nextDay.getDate() + 1);

    async function seedParityUser(user: TestUserFixture, prefix: string) {
      const deckId = await ensureDeck(user, `parity-${prefix.slice(0, 4)}`);
      const allIds = [1, 2, 3, 4, 5, 6, 7].map((index) => prefixedUuid(prefix, index));
      await seedCards(user, deckId, allIds, `parity ${prefix}`);
      const pairIds = allIds.slice(3);
      await insertReviewStates([
        stateRow(user.id, allIds[0]!, { next_review_at: naturalBase.toISOString() }),
        stateRow(user.id, allIds[1]!, { next_review_at: naturalBase.toISOString() }),
        stateRow(user.id, allIds[2]!, { next_review_at: nextDay.toISOString() }),
        ...pairIds.map((flashcardId) =>
          stateRow(user.id, flashcardId, {
            interval_days: 40,
            repetitions: 1,
            easiness_factor: 2.5,
            next_review_at: '2099-01-01T00:00:00.000Z',
          }),
        ),
      ]);
      return pairIds;
    }

    const logPairIds = await seedParityUser(logUser, 'b1000000-0000-4000-8000-');
    const batchPairIds = await seedParityUser(batchUser, 'b2000000-0000-4000-8000-');

    await mockSignedInUser(logUser);
    for (const id of logPairIds) {
      const { request, params } = createNextRequestWithParams(
        `http://localhost/api/v1/flashcards/${id}/practice`,
        { id },
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ wasCorrect: true, confidenceLevel: 3 }),
        },
      );
      const response = await logPractice(request, { params });
      expect(response.status, await response.clone().text()).toBe(201);
    }

    await mockSignedInUser(batchUser);
    const batchResult = await postBatch({
      mode: 'review',
      items: batchPairIds.map((flashcardId) => ({
        flashcardId,
        wasCorrect: true,
        confidenceLevel: 3,
      })),
    });
    expect(batchResult.status, batchResult.text).toBe(200);
    expect(batchResult.body?.data?.results).toHaveLength(4);

    async function offsets(userId: string, ids: readonly string[]): Promise<number[]> {
      const { data, error } = await createSeedDb()
        .from('flashcard_review_state')
        .select('flashcard_id, next_review_at')
        .eq('user_id', userId)
        .in('flashcard_id', [...ids]);
      if (error) throw new Error(`read parity states failed: ${error.message}`);
      const byId = new Map(data.map((row) => [row.flashcard_id, row.next_review_at]));
      return ids.map((id) => {
        const iso = byId.get(id);
        if (!iso) throw new Error(`missing review state for ${id}`);
        return Math.floor((new Date(iso).getTime() - naturalBase.getTime()) / 86_400_000 + 0.5);
      });
    }

    const logOffsets = await offsets(logUser.id, logPairIds);
    const batchOffsets = await offsets(batchUser.id, batchPairIds);
    expect(new Set(logOffsets).size).toBe(4);
    expect(batchOffsets).toEqual(logOffsets);
  });

  it('keeps dropped cards out of load-balance dates for later in-scope cards', async () => {
    const logUser = await createTestUser({ role: 'student' });
    const batchUser = await createTestUser({ role: 'student' });
    userIds.push(logUser.id, batchUser.id);

    const logDeckId = await ensureDeck(logUser, 'drop-parity-log');
    const batchDeckId = await ensureDeck(batchUser, 'drop-parity-batch');
    const foreignDeckId = await ensureDeck(foreignUser, 'drop-parity-foreign');
    const logCardId = prefixedUuid('b5000000-0000-4000-8000-', 1);
    const batchCardId = prefixedUuid('b5000000-0000-4000-8000-', 2);
    const missingId = prefixedUuid('b5000000-0000-4000-8000-', 3);
    const foreignCardId = prefixedUuid('b5000000-0000-4000-8000-', 4);
    await seedCards(logUser, logDeckId, [logCardId], 'drop-parity-log');
    await seedCards(batchUser, batchDeckId, [batchCardId], 'drop-parity-batch');
    await seedCards(foreignUser, foreignDeckId, [foreignCardId], 'drop-parity-foreign');

    await mockSignedInUser(logUser);
    expect((await postLogConfidence4(missingId)).status).toBe(404);
    expect((await postLogConfidence4(foreignCardId)).status).toBe(404);
    expect((await postLogConfidence4(logCardId)).status).toBe(201);

    await mockSignedInUser(batchUser);
    const batchResult = await postBatch({
      mode: 'review',
      items: [missingId, foreignCardId, batchCardId].map((flashcardId) => ({
        flashcardId,
        wasCorrect: true,
        confidenceLevel: 4,
      })),
    });
    expect(batchResult.status, batchResult.text).toBe(200);
    expect(batchResult.body?.data?.results.map((row) => row.flashcardId)).toEqual([batchCardId]);

    expect(await nextReviewAtFor(batchUser.id, batchCardId)).toBe(
      await nextReviewAtFor(logUser.id, logCardId),
    );
  });

  it('aggregates get_review_load_counts with JS Math.round offsets, clamped fuzz and actor isolation', async () => {
    const deckId = await ensureDeck(isolatedUser, 'rounding');
    const foreignDeckId = await ensureDeck(foreignUser, 'rounding-foreign');
    const ids = Array.from({ length: 8 }, (_, index) =>
      prefixedUuid('b3000000-0000-4000-8000-', index + 1),
    );
    const foreignCardId = prefixedUuid('b4000000-0000-4000-8000-', 1);
    await seedCards(isolatedUser, deckId, ids, 'rounding');
    await seedCards(foreignUser, foreignDeckId, [foreignCardId], 'rounding foreign');
    const base = new Date('2026-06-15T00:00:00.000Z');
    const baseMs = base.getTime();
    const dayMs = 86_400_000;
    const atDays = (days: number) => new Date(baseMs + days * dayMs).toISOString();
    await insertReviewStates([
      stateRow(isolatedUser.id, ids[0]!, { next_review_at: atDays(0.4) }),
      stateRow(isolatedUser.id, ids[1]!, { next_review_at: atDays(-0.4) }),
      stateRow(isolatedUser.id, ids[2]!, { next_review_at: atDays(0.6) }),
      stateRow(isolatedUser.id, ids[3]!, { next_review_at: atDays(-0.6) }),
      stateRow(isolatedUser.id, ids[4]!, { next_review_at: atDays(3.4) }),
      stateRow(isolatedUser.id, ids[5]!, { next_review_at: atDays(-2.6) }),
      stateRow(isolatedUser.id, ids[6]!, { next_review_at: atDays(3.6) }),
      stateRow(isolatedUser.id, ids[7]!, { next_review_at: atDays(-3.2) }),
      stateRow(foreignUser.id, foreignCardId, { next_review_at: atDays(0.4) }),
    ]);

    const client = await signInClient(isolatedUser);
    const result = await client.rpc('get_review_load_counts', {
      p_bases: [base.toISOString()],
      p_fuzz: 9,
    });
    expect(result.error).toBeNull();
    const rows = asJson<Array<{ base: string; offset: number; count: number }>>(result.data);
    expect(rows).toHaveLength(7);
    const counts = new Map(rows.map((row) => [row.offset, row.count]));
    expect(counts).toEqual(
      new Map([
        [-3, 1],
        [-2, 0],
        [-1, 1],
        [0, 2],
        [1, 1],
        [2, 0],
        [3, 1],
      ]),
    );

    const otherClient = await signInClient(foreignUser);
    const other = await otherClient.rpc('get_review_load_counts', {
      p_bases: [base.toISOString()],
      p_fuzz: 3,
    });
    expect(other.error).toBeNull();
    const otherRows = asJson<Array<{ offset: number; count: number }>>(other.data);
    expect(otherRows).toHaveLength(7);
    expect(new Map(otherRows.map((row) => [row.offset, row.count]))).toEqual(
      new Map([
        [-3, 0],
        [-2, 0],
        [-1, 0],
        [0, 1],
        [1, 0],
        [2, 0],
        [3, 0],
      ]),
    );

    // The owner connection bypasses RLS, so the explicit actor filter alone
    // keeps the foreign state out of the isolated user's counts.
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: isolatedUser.id })}, false)`;
      const [ownerResult] = await sql`
        select public.get_review_load_counts(array[${base.toISOString()}]::timestamptz[], 3) as payload
      `;
      const ownerRows = asJson<Array<{ offset: number; count: number }>>(ownerResult?.payload);
      expect(new Map(ownerRows.map((row) => [row.offset, row.count]))).toEqual(counts);
    } finally {
      await sql.end();
    }
  });
});
