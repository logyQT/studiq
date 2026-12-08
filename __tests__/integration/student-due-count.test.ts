import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { asJson } from '#test/helpers/json';
import { createTestUser, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  createServiceClient,
  mockUser,
  seedOrgMembership,
  seedOrganization,
} from '#test/integration/helpers';
import { createNextRequest, latestShippedFunction } from '#test/integration/test-utils';
import { GET as getDueCount } from '@/app/(backend)/api/v1/flashcards/practice/due/count/route';
import { GET as getStudentStats } from '@/app/(backend)/api/v1/stats/student/route';

/**
 * #1815 — the dashboard `dueToday` is the practice due count for the same caller
 * and scope. The review-state row carries no scope and no exclusion rule, so a
 * count of those rows promised cards the practice queue would not serve:
 * `suspended_cards`, `suspended_decks` and an active leech rest all hide a card
 * from the queue but kept it in the dashboard.
 *
 * The two numbers are read from their two routes, in both scopes, and asserted
 * twice each: equal to each other **and** to the absolute count. Equality alone
 * cannot see a broken rule when both surfaces share the definition, so the
 * absolute value is what a dropped exclusion turns red.
 *
 * Tenant: two throwaway accounts. The personal account owns four due cards, one
 * per exclusion case; the org account is a `member` with two due org cards and
 * one due personal card, so the org answer (2) differs from the personal one (1)
 * and neither scope can pass by counting the other's rows.
 */

const BASE_URL = 'http://localhost';

interface Envelope<T> {
  success: boolean;
  data: T;
}

interface Counts {
  dashboard: number;
  practice: number;
}

const service = createServiceClient();

/**
 * The shipped `get_due_breakdown` body, installed from its migration before the
 * assertions. A copy here could pass while production ships another rule, and a
 * mutation to the migration has to reach the database to turn this suite red.
 */
const SHIPPED_DUE_RULE = latestShippedFunction('get_due_breakdown');

function requireLocalDatabaseUrl(): string {
  const raw = process.env.SUPABASE_DB_URL;
  if (!raw) {
    throw new Error(
      "student-due-count needs SUPABASE_DB_URL pointing at this checkout's local Supabase: " +
        'the due rule is installed from its migration, so a mutation to that file reaches the ' +
        'database. Run the suite through `bun run env:run -- bun run test:integration`.',
    );
  }
  const { hostname } = new URL(raw);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error('student-due-count must run against the local stack, not a remote database');
  }
  return raw;
}

async function insertDeck(name: string, createdBy: string, organizationId: string | null) {
  const { data, error } = await service
    .from('flashcard_decks')
    .insert({ name, created_by: createdBy, organization_id: organizationId })
    .select('id')
    .single();
  if (error) throw new Error(`[setup] deck insert failed: ${error.message}`);
  return data.id;
}

async function insertCard(
  deckId: string,
  front: string,
  createdBy: string,
  organizationId: string | null,
) {
  const { data, error } = await service
    .from('flashcards')
    .insert({
      front,
      back: `${front} back`,
      created_by: createdBy,
      organization_id: organizationId,
      deck_id: deckId,
    })
    .select('id')
    .single();
  if (error) throw new Error(`[setup] card insert failed: ${error.message}`);
  return data.id;
}

/** One due review state; `leechRestUntil` moves the card into an active rest. */
async function insertDueState(userId: string, flashcardId: string, leechRestUntil?: string) {
  const { error } = await service.from('flashcard_review_state').insert({
    user_id: userId,
    flashcard_id: flashcardId,
    easiness_factor: 2.5,
    interval_days: 1,
    repetitions: 1,
    next_review_at: new Date(Date.now() - 60_000).toISOString(),
    ...(leechRestUntil ? { is_leech: true, leech_stage: 1, leech_rest_until: leechRestUntil } : {}),
  });
  if (error) throw new Error(`[setup] review state failed: ${error.message}`);
}

async function suspendCard(userId: string, flashcardId: string) {
  const { error } = await service
    .from('suspended_cards')
    .insert({ user_id: userId, flashcard_id: flashcardId, reason: 'manual' });
  if (error) throw new Error(`[setup] card suspension failed: ${error.message}`);
}

async function suspendDeck(userId: string, deckId: string) {
  const { error } = await service
    .from('suspended_decks')
    .insert({ user_id: userId, deck_id: deckId });
  if (error) throw new Error(`[setup] deck suspension failed: ${error.message}`);
}

async function readCounts(cookies: Record<string, string>): Promise<Counts> {
  const statsResponse = await getStudentStats(
    createNextRequest(`${BASE_URL}/api/v1/stats/student`, undefined, cookies),
  );
  const practiceResponse = await getDueCount(
    createNextRequest(`${BASE_URL}/api/v1/flashcards/practice/due/count`, undefined, cookies),
  );
  expect(statsResponse.status, 'GET /api/v1/stats/student').toBe(200);
  expect(practiceResponse.status, 'GET /api/v1/flashcards/practice/due/count').toBe(200);
  const stats = asJson<Envelope<{ dueToday: number }>>(await statsResponse.json()).data;
  const practice = asJson<Envelope<{ count: number }>>(await practiceResponse.json()).data;
  return { dashboard: stats.dueToday, practice: practice.count };
}

async function cleanupUser(user: TestUserFixture) {
  await service.from('suspended_cards').delete().eq('user_id', user.id);
  await service.from('suspended_decks').delete().eq('user_id', user.id);
  await service.from('flashcard_review_state').delete().eq('user_id', user.id);
  await service.from('flashcards').delete().eq('created_by', user.id);
  await service.from('flashcard_decks').delete().eq('created_by', user.id);
  await service.auth.admin.deleteUser(user.id).catch(() => {});
}

describe('student due count agrees with the practice queue (#1815)', () => {
  let personalUser: TestUserFixture;
  let orgStudent: TestUserFixture;
  let orgId: string;

  beforeAll(async () => {
    const sql = postgres(requireLocalDatabaseUrl(), { max: 1, onnotice: () => {} });
    try {
      await sql.unsafe(SHIPPED_DUE_RULE);
    } finally {
      await sql.end();
    }

    personalUser = await createTestUser({ role: 'student' });

    // One card per deck: suspending a deck must hide exactly one card, not the
    // whole fixture, so the remaining three exclusions stay separable.
    const decks = await Promise.all(
      [0, 1, 2, 3].map((index) => insertDeck(`due-${index}-${Date.now()}`, personalUser.id, null)),
    );
    const cards = await Promise.all(
      decks.map((deckId, index) => insertCard(deckId, `due-card-${index}`, personalUser.id, null)),
    );
    const [plainCardId, suspendedCardId, restingCardId, deckSuspendedCardId] = cards;

    await insertDueState(personalUser.id, plainCardId!);
    await insertDueState(personalUser.id, suspendedCardId!);
    await insertDueState(
      personalUser.id,
      restingCardId!,
      new Date(Date.now() + 7 * 86_400_000).toISOString(),
    );
    await insertDueState(personalUser.id, deckSuspendedCardId!);
    await suspendCard(personalUser.id, suspendedCardId!);
    await suspendDeck(personalUser.id, decks[3]!);

    // A second caller in an org: two due org cards and one due personal card, so
    // the org answer and the personal answer differ.
    const seeded = await seedOrganization(`due-count-${Date.now()}`);
    orgId = seeded.org.id;
    orgStudent = await createTestUser({ role: 'student' });
    await seedOrgMembership({
      organizationId: orgId,
      userId: orgStudent.id,
      orgRoleId: seeded.memberRoleId,
    });
    const orgDeck = await insertDeck(`org-due-${Date.now()}`, orgStudent.id, orgId);
    const orgCardA = await insertCard(orgDeck, 'org-due-a', orgStudent.id, orgId);
    const orgCardB = await insertCard(orgDeck, 'org-due-b', orgStudent.id, orgId);
    const personalDeck = await insertDeck(`personal-due-${Date.now()}`, orgStudent.id, null);
    const personalCard = await insertCard(personalDeck, 'personal-due', orgStudent.id, null);
    for (const cardId of [orgCardA, orgCardB, personalCard]) {
      await insertDueState(orgStudent.id, cardId);
    }
  });

  afterAll(async () => {
    await cleanupUser(personalUser);
    await cleanupUser(orgStudent);
    await cleanupOrganizationDeep(orgId);
  });

  it('excludes a suspended card, a suspended deck card and a resting leech in the personal scope', async () => {
    mockUser(personalUser);

    const counts = await readCounts({});

    expect(counts.dashboard, 'dashboard dueToday: only the plain due card').toBe(1);
    expect(counts.practice, 'practice due count: only the plain due card').toBe(1);
    expect(counts.dashboard, 'the two surfaces answer the same number').toBe(counts.practice);
  });

  it('narrows the org count to the active org’s practice queue', async () => {
    mockUser(orgStudent);
    const cookies = { active_org_id: orgId };

    const personal = await readCounts({});
    const org = await readCounts(cookies);

    expect(personal.dashboard, 'personal scope: only the personal due card').toBe(1);
    expect(personal.practice, 'personal scope: the practice queue').toBe(1);
    expect(org.dashboard, 'org scope: the two org due cards, not the personal one').toBe(2);
    expect(org.practice, 'org scope: the practice queue').toBe(2);
    expect(org.dashboard, 'org scope: the two surfaces answer the same number').toBe(org.practice);
  });
});
