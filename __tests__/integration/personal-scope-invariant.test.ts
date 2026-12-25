import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import * as supabaseModule from '@studiq/server/lib/supabase/server';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@studiq/server/types/database';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asJson } from '#test/helpers/json';
import { createSeedDb } from '#test/helpers/tenant-seed';
import { createTestUser, seedViaApi, type TestUserFixture } from '#test/helpers/test-user';
import { cleanupOrganizationDeep, seedOrgMembership } from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { GET as getStudentOverview } from '@/app/(backend)/api/v1/stats/student/overview/route';
import {
  GET as getDeck,
  PUT as updateDeck,
  DELETE as deleteDeck,
} from '@/app/(backend)/api/v1/flashcards/decks/[id]/route';
import {
  GET as listDecks,
  POST as createDeck,
} from '@/app/(backend)/api/v1/flashcards/decks/route';
import {
  GET as getCard,
  PUT as updateCard,
  DELETE as deleteCard,
} from '@/app/(backend)/api/v1/flashcards/[id]/route';
import { GET as listCards, POST as createCard } from '@/app/(backend)/api/v1/flashcards/route';
import {
  GET as getBank,
  PUT as updateBank,
  DELETE as deleteBank,
} from '@/app/(backend)/api/v1/questions/banks/[id]/route';
import { GET as exportBank } from '@/app/(backend)/api/v1/questions/banks/[id]/export/route';
import { GET as listBanks, POST as createBank } from '@/app/(backend)/api/v1/questions/banks/route';
import {
  GET as getQuestion,
  PUT as updateQuestion,
  DELETE as deleteQuestion,
} from '@/app/(backend)/api/v1/questions/[id]/route';
import { GET as questionUsage } from '@/app/(backend)/api/v1/questions/[id]/usage/route';
import { POST as questionUsageBatch } from '@/app/(backend)/api/v1/questions/usage/route';
import {
  GET as listQuestions,
  POST as createQuestion,
} from '@/app/(backend)/api/v1/questions/route';
import {
  GET as getTopic,
  PUT as updateTopic,
  DELETE as deleteTopic,
} from '@/app/(backend)/api/v1/topics/[id]/route';
import { GET as listTopics, POST as createTopic } from '@/app/(backend)/api/v1/topics/route';
import { GET as search } from '@/app/(backend)/api/v1/search/route';
import { POST as generateQuiz } from '@/app/(backend)/api/v1/quiz/new/route';
import { POST as practiceReset } from '@/app/(backend)/api/v1/flashcards/practice/reset/route';
import { GET as practiceCardsStats } from '@/app/(backend)/api/v1/flashcards/practice/cards-stats/route';
import { GET as practiceDueBreakdown } from '@/app/(backend)/api/v1/flashcards/practice/due/breakdown/route';
import { GET as practiceDueCount } from '@/app/(backend)/api/v1/flashcards/practice/due/count/route';
import { GET as practiceNew } from '@/app/(backend)/api/v1/flashcards/practice/new/route';
import { GET as practicePrepare } from '@/app/(backend)/api/v1/flashcards/practice/prepare/route';
import { GET as practiceReview } from '@/app/(backend)/api/v1/flashcards/practice/review/route';
import { GET as practiceSettings } from '@/app/(backend)/api/v1/flashcards/practice/settings/route';
import { GET as practiceStats } from '@/app/(backend)/api/v1/flashcards/practice/stats/route';
import { GET as cardPracticeStats } from '@/app/(backend)/api/v1/flashcards/[id]/practice/stats/route';
import { POST as logCardPractice } from '@/app/(backend)/api/v1/flashcards/[id]/practice/route';
import { POST as batchFlashcardAction } from '@/app/(backend)/api/v1/flashcards/batch/[action]/route';
import { GET as getStudentStats } from '@/app/(backend)/api/v1/stats/student/route';
import { GET as getTeacherStats } from '@/app/(backend)/api/v1/stats/teacher/route';
import { GET as getWeakPoints } from '@/app/(backend)/api/v1/stats/weak-points/route';

/**
 * #1711 — the personal-scope invariant, discovered surface by surface.
 *
 * Invariant: with `active_scope=personal` and no verified `active_org_id`, no
 * response and no side effect names a row whose `organization_id` is not NULL,
 * and the caller's own NULL-org row is still reachable.
 *
 * The fixture is one member of one org who owns the same content personally and
 * inside the org. Every case asserts both sides: the org row id is absent and
 * the personal row id is present. An empty answer fails the include side, so
 * "refuse everything" does not count as a pass.
 *
 * Red by design in discovery. Do not skip, do not wrap, do not "fix" a case by
 * changing product code.
 */

const BASE_URL = 'http://localhost';
const PASSWORD = 'PersInvariant1711!';
const PERSONAL_COOKIES = { active_scope: 'personal' };
/** The authoring floor is a real sentence (>= 80 chars), and it must not name an option. */
const QUESTION_EXPLANATION =
  'The correct option follows from the definition in the prompt, and the other options describe unrelated properties.';

interface Session {
  user: TestUserFixture;
  build: () => SupabaseClient<Database>;
}

interface Observed {
  status: number;
  body: string;
}

interface Envelope<T> {
  success: boolean;
  data: T;
}

/** The content counts `GET /stats/student` answers; the modal fields stay unread. */
interface StudentStatsCounts {
  totalDecks: number;
  totalFlashcards: number;
  totalQuestionsCreated: number;
  dueToday: number;
}

/** `GET /stats/teacher` fields the personal-scope case reads. */
interface TeacherStatsAnswer {
  totalQuestions: number;
  totalFlashcards: number;
  bySubject: Array<{ subjectId: string; subjectName: string | null; questionCount: number }>;
  subject: { problematicQuestions: Array<{ id: string }> };
}

type DetailHandler = (
  req: Parameters<typeof getDeck>[0],
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;

async function signIn(user: TestUserFixture): Promise<Session> {
  const jar = new Map<string, string>();
  const build = () =>
    createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => [...jar].map(([name, value]) => ({ name, value })),
          setAll: (cookiesToSet) => {
            for (const { name, value } of cookiesToSet) jar.set(name, value);
          },
        },
      },
    );

  const { error } = await build().auth.signInWithPassword({
    email: user.email,
    password: PASSWORD,
  });
  if (error) throw new Error(`[setup] signIn failed for ${user.email}: ${error.message}`);
  return { user, build };
}

function actAs(session: Session): void {
  vi.mocked(supabaseModule.createClient).mockImplementation(() => Promise.resolve(session.build()));
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The inventory key a called URL names, with a dynamic segment read as `[id]`. */
function inventoryRoute(url: string): string {
  const path = new URL(url).pathname.replace(/^\/api\/v1\//, '');
  return path
    .split('/')
    .map((segment) => (UUID_SEGMENT.test(segment) ? '[id]' : segment))
    .join('/');
}

/** Routes this suite actually called; the inventory guard below reads it. */
const EXERCISED_ROUTES = new Set<string>();

async function call(
  handler: (req: Parameters<typeof getDeck>[0]) => Promise<Response>,
  url: string,
  init?: RequestInit,
  cookies: Record<string, string> = PERSONAL_COOKIES,
): Promise<Observed> {
  EXERCISED_ROUTES.add(inventoryRoute(url));
  const res = await handler(createNextRequest(url, init ?? { method: 'GET' }, cookies));
  return { status: res.status, body: await res.text() };
}

function detail(
  handler: DetailHandler,
  id: string,
): (req: Parameters<typeof getDeck>[0]) => Promise<Response> {
  return (req) => handler(req, { params: Promise.resolve({ id }) });
}

/** `POST /api/v1/flashcards/batch/[action]`, bound to one action segment. */
function batchAction(action: string): (req: Parameters<typeof getDeck>[0]) => Promise<Response> {
  return (req) => batchFlashcardAction(req, { params: Promise.resolve({ action }) });
}

/** One single-item batch practice write: the shape the session client sends. */
function sendBatchPractice(flashcardId: string): Promise<Observed> {
  return call(batchAction('practice'), `${BASE_URL}/api/v1/flashcards/batch/practice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'review',
      items: [{ flashcardId, wasCorrect: true, confidenceLevel: 3 }],
    }),
  });
}

/** `POST /api/v1/flashcards/practice/reset`: the number of schedule rows it removed. */
async function resetDeck(deckId: string): Promise<number> {
  const observed = await call(practiceReset, `${BASE_URL}/api/v1/flashcards/practice/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deckId }),
  });
  expect(observed.status, 'practice reset status').toBe(200);
  return asJson<Envelope<{ reset: number }>>(JSON.parse(observed.body)).data.reset;
}

/**
 * Both sides of the invariant for one response body. UUIDs do not collide, so a
 * substring search over the serialised answer is the exact question "does this
 * response name the row". Soft assertions report both sides in one run.
 */
function expectBothSides(surface: string, body: string, personalId: string, orgId: string): void {
  const leaked = body.includes(orgId);
  const missing = !body.includes(personalId);
  expect.soft(leaked, `${surface}: org row ${orgId} leaked into the personal answer`).toBe(false);
  expect
    .soft(missing, `${surface}: personal row ${personalId} is absent (empty or foreign answer)`)
    .toBe(false);
}

const API_ROOT = join(process.cwd(), 'apps/web/src/app/(backend)/api/v1');

/** Top-level route areas that carry personal content. */
const CONTENT_AREAS = new Set(['flashcards', 'questions', 'topics', 'search', 'quiz', 'stats']);

/**
 * Routes the inventory covers. Every entry names a surface the suite exercises;
 * the guard below fails when a route in a content area is neither here nor in
 * EXEMPT with a reason and an issue number.
 */
const INVENTORY_ROUTES = new Set([
  'flashcards',
  'flashcards/[id]',
  'flashcards/[id]/practice',
  'flashcards/[id]/practice/stats',
  'flashcards/decks',
  'flashcards/decks/[id]',
  'flashcards/practice/cards-stats',
  'flashcards/practice/due/breakdown',
  'flashcards/practice/due/count',
  'flashcards/practice/new',
  'flashcards/practice/prepare',
  'flashcards/practice/reset',
  'flashcards/practice/review',
  'flashcards/practice/settings',
  'flashcards/practice/stats',
  'questions',
  'questions/[id]',
  'questions/[id]/usage',
  'questions/banks',
  'questions/banks/[id]',
  'questions/banks/[id]/export',
  'questions/usage',
  'search',
  'quiz/new',
  'stats/student',
  'stats/student/overview',
  'stats/teacher',
  'stats/weak-points',
  'topics',
  'topics/[id]',
]);

/**
 * Content routes the inventory deliberately leaves out. Each needs a reason and
 * an issue number; the guard reports the count, so the list cannot grow silently.
 */
const EXEMPT: Record<string, { reason: string; issue: string }> = {
  'flashcards/[id]/copy': {
    reason: 'copies one card inside the caller scope; covered by card read and create',
    issue: '#1711',
  },
  'flashcards/batch/[action]': {
    reason:
      'batch write path; its `practice` action refuses each unreadable card per item (batch practice cases), the other actions are covered by the single-row write cases',
    issue: '#1711',
  },
  'flashcards/decks/batch/[action]': {
    reason: 'batch write path; the single-row write cases cover the scope guard',
    issue: '#1711',
  },
  'flashcards/export/csv': {
    reason: 'export of the already-scoped card list',
    issue: '#1711',
  },
  'flashcards/import/csv': {
    reason: 'import write lands in the caller scope; covered by card create',
    issue: '#1711',
  },
  'flashcards/media/upload': {
    reason: 'stores a file; names no content row',
    issue: '#1711',
  },
  'flashcards/practice': {
    reason: 'placeholder GET that answers an empty list; it reads and names no content row',
    issue: '#1711',
  },
  'flashcards/practice/sessions/complete': {
    reason: 'study-session write; the student stats case reads the link it creates',
    issue: '#1711',
  },
  'flashcards/practice/states': {
    reason: 'practice state breakdown; counts only, covered by practice stats',
    issue: '#1711',
  },
  'flashcards/stats/teacher': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'flashcards/stats/teacher/difficulty/[bucket]': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'questions/[id]/duplicate': {
    reason: 'copy write; lands in the caller scope, covered by question create',
    issue: '#1711',
  },
  'questions/[id]/ledger': {
    reason: 'staff exposure ledger for an org item',
    issue: '#1711',
  },
  'questions/[id]/reports': {
    reason: 'student reports on one item; org-only surface',
    issue: '#1711',
  },
  'questions/[id]/reveal': {
    reason: 'reads one item the detail case already proves reachable',
    issue: '#1711',
  },
  'questions/banks/[id]/import': {
    reason: 'import write; lands in the bank tenant, covered by question create',
    issue: '#1711',
  },
  'questions/batch/[action]': {
    reason: 'batch write path; each item goes through the single-row guards (#1333)',
    issue: '#1711',
  },
  'questions/banks/batch/[action]': {
    reason: 'batch write path; the single-row write cases cover the scope guard',
    issue: '#1711',
  },
  'quiz/[attemptId]': {
    reason: 'reads one attempt; names no content row',
    issue: '#1711',
  },
  'quiz/[attemptId]/answers': {
    reason: 'writes attempt answers; names no content row',
    issue: '#1711',
  },
  'quiz/[attemptId]/check': {
    reason: 'checks one attempt answer; names no content row',
    issue: '#1711',
  },
  'quiz/attempts': {
    reason: 'lists the caller attempts; names no content row',
    issue: '#1711',
  },
  'stats/activity': {
    reason: 'attempt and session counts only; names no content row',
    issue: '#1711',
  },
  'stats/forecast': {
    reason: 'due counts per day only; review-forecast.test.ts pins the access filter',
    issue: '#1325',
  },
  'stats/student/insights': {
    // The counts are the caller's own answers and reviews, but the mastery block
    // names a topic and counts its cross-scope reviews. The topic link is #1777;
    // no card, deck or question row appears in this answer.
    reason: 'own attempt and review aggregates, plus per-topic names owned by #1777',
    issue: '#1777',
  },
  'stats/teacher/activity': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'stats/teacher/feed': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'stats/teacher/groups': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'stats/teacher/quizzes': {
    reason: 'teacher-only org aggregate',
    issue: '#1711',
  },
  'topics/batch/[action]': {
    reason: 'batch write path; the single-row write cases cover the scope guard',
    issue: '#1711',
  },
};

const EXPECTED_EXEMPTIONS = 30;

type ContentTable = 'flashcard_decks' | 'flashcards' | 'question_banks' | 'questions' | 'topics';

function deriveContentRoutes(): string[] {
  const routes: string[] = [];
  const pending = [API_ROOT];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (!dir) break;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
        continue;
      }
      if (entry.name !== 'route.ts') continue;
      const route = relative(API_ROOT, dir).split(sep).join('/');
      const area = route.split('/')[0];
      if (area && CONTENT_AREAS.has(area)) routes.push(route);
    }
  }
  return routes.toSorted();
}

interface ContentIds {
  deckId: string;
  cardId: string;
  newCardId: string;
  bankId: string;
  questionId: string;
  topicId: string;
}

interface Fixture {
  personal: ContentIds;
  org: ContentIds;
  orgId: string;
}

describe('personal scope invariant (#1711)', () => {
  const service = createSeedDb();
  const tag = `${Date.now()}`;

  let managerUser: TestUserFixture;
  let memberUser: TestUserFixture;
  let member: Session;
  let fixture: Fixture;
  let createdOrgId: string | null = null;

  async function insertDeck(name: string, organizationId: string | null): Promise<string> {
    const { data, error } = await service
      .from('flashcard_decks')
      .insert({ name, created_by: memberUser.id, organization_id: organizationId })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] deck insert failed: ${error.message}`);
    return data.id;
  }

  async function insertCard(
    deckId: string,
    front: string,
    organizationId: string | null,
  ): Promise<string> {
    const { data, error } = await service
      .from('flashcards')
      .insert({
        front,
        back: `${front} back`,
        created_by: memberUser.id,
        organization_id: organizationId,
        deck_id: deckId,
      })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] card insert failed: ${error.message}`);
    return data.id;
  }

  async function insertBank(name: string, organizationId: string | null): Promise<string> {
    const { data, error } = await service
      .from('question_banks')
      .insert({ name, created_by: memberUser.id, organization_id: organizationId })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] bank insert failed: ${error.message}`);
    return data.id;
  }

  async function insertQuestion(
    bankId: string,
    content: string,
    organizationId: string | null,
  ): Promise<string> {
    const { data, error } = await service
      .from('questions')
      .insert({
        type: 'mcq',
        content,
        explanation: QUESTION_EXPLANATION,
        created_by: memberUser.id,
        organization_id: organizationId,
        bank_id: bankId,
      })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] question insert failed: ${error.message}`);

    const { error: optionsError } = await service.from('question_options').insert([
      { question_id: data.id, content: `${content} a`, is_correct: true, order_index: 0 },
      { question_id: data.id, content: `${content} b`, is_correct: false, order_index: 1 },
      { question_id: data.id, content: `${content} c`, is_correct: false, order_index: 2 },
    ]);
    if (optionsError) throw new Error(`[setup] question options failed: ${optionsError.message}`);
    return data.id;
  }

  async function insertTopic(name: string, organizationId: string | null): Promise<string> {
    const { data, error } = await service
      .from('topics')
      .insert({ name, created_by: memberUser.id, organization_id: organizationId })
      .select('id')
      .single();
    if (error) throw new Error(`[setup] topic insert failed: ${error.message}`);
    return data.id;
  }

  async function seedContent(suffix: string, organizationId: string | null): Promise<ContentIds> {
    const deckId = await insertDeck(`${suffix}-deck-${tag}`, organizationId);
    const cardId = await insertCard(deckId, `${suffix}-card-${tag}`, organizationId);
    const newCardId = await insertCard(deckId, `${suffix}-new-${tag}`, organizationId);
    const bankId = await insertBank(`${suffix}-bank-${tag}`, organizationId);
    const questionId = await insertQuestion(bankId, `${suffix}-question-${tag}`, organizationId);
    const topicId = await insertTopic(`${suffix}-topic-${tag}`, organizationId);
    return { deckId, cardId, newCardId, bankId, questionId, topicId };
  }

  async function insertReviewState(flashcardId: string, nextReviewAt: string): Promise<void> {
    const { error } = await service.from('flashcard_review_state').insert({
      user_id: memberUser.id,
      flashcard_id: flashcardId,
      easiness_factor: 2.5,
      interval_days: 1,
      repetitions: 1,
      next_review_at: nextReviewAt,
    });
    if (error) throw new Error(`[setup] review state failed: ${error.message}`);
  }

  async function insertPractice(flashcardId: string): Promise<void> {
    const { error } = await service.from('flashcard_practice').insert({
      user_id: memberUser.id,
      flashcard_id: flashcardId,
      was_correct: true,
      practiced_at: new Date(Date.now() - 60_000).toISOString(),
    });
    if (error) throw new Error(`[setup] practice row failed: ${error.message}`);
  }

  /** The caller's practice rows for one card, read around a write case. */
  async function practiceCount(flashcardId: string): Promise<number> {
    const { count } = await service
      .from('flashcard_practice')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', memberUser.id)
      .eq('flashcard_id', flashcardId);
    return count ?? 0;
  }

  async function insertStudySession(deckIds: string[], completedAt: string): Promise<void> {
    const { error } = await service.from('flashcard_study_sessions').insert({
      user_id: memberUser.id,
      started_at: new Date(new Date(completedAt).getTime() - 60_000).toISOString(),
      completed_at: completedAt,
      duration_ms: 60_000,
      cards_studied: 1,
      cards_correct: 1,
      deck_ids: deckIds,
      mode: 'review',
    });
    if (error) throw new Error(`[setup] study session failed: ${error.message}`);
  }

  /**
   * One untyped read for the five content tables: the typed client cannot resolve
   * a union of table names, and this assertion only needs `id` and the org column.
   */
  async function lookupRow(
    table: ContentTable,
    id: string,
  ): Promise<{ id: string; organization_id: string | null } | null> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- untyped read, see helpers.ts
    const client = service as SupabaseClient;
    const result = await client
      .from(table)
      .select('id, organization_id')
      .eq('id', id)
      .maybeSingle();
    const { data, error } = asJson<{ data: unknown; error: { message: string } | null }>(result);
    if (error) throw new Error(`[assert] ${table} lookup failed: ${error.message}`);
    return asJson<{ id: string; organization_id: string | null } | null>(data);
  }

  async function organizationOf(table: ContentTable, id: string): Promise<string | null> {
    const row = await lookupRow(table, id);
    if (!row) throw new Error(`[assert] ${table} ${id} is missing`);
    return row.organization_id;
  }

  async function exists(table: ContentTable, id: string): Promise<boolean> {
    return (await lookupRow(table, id)) !== null;
  }

  beforeAll(async () => {
    managerUser = await createTestUser({ role: 'manager', password: PASSWORD });
    const seeded = await seedViaApi(managerUser, { org: `personal-invariant-1711-${tag}` });
    const orgId = seeded.orgId;
    if (!orgId) throw new Error('[setup] org seeding failed');
    createdOrgId = orgId;

    const { data: memberRole, error: roleError } = await service
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    if (roleError) throw new Error('[setup] member org role missing');

    memberUser = await createTestUser({ role: 'student', password: PASSWORD });
    await seedOrgMembership({
      organizationId: orgId,
      userId: memberUser.id,
      orgRoleId: memberRole.id,
    });
    member = await signIn(memberUser);

    fixture = {
      orgId,
      personal: await seedContent('personal', null),
      org: await seedContent('org', orgId),
    };

    const past = new Date(Date.now() - 60_000).toISOString();
    await insertReviewState(fixture.personal.cardId, past);
    await insertReviewState(fixture.org.cardId, past);
    await insertPractice(fixture.personal.cardId);
    await insertPractice(fixture.org.cardId);

    // The latest study session points at the org deck: the dashboard resume link
    // must not prefer it in the personal scope (#1777's cross-scope link).
    await insertStudySession(
      [fixture.personal.deckId],
      new Date(Date.now() - 120_000).toISOString(),
    );
    await insertStudySession([fixture.org.deckId], new Date(Date.now() - 60_000).toISOString());

    actAs(member);
  });

  afterAll(async () => {
    await service.from('flashcard_practice').delete().eq('user_id', memberUser.id);
    await service.from('flashcard_review_state').delete().eq('user_id', memberUser.id);
    await service.from('flashcard_study_sessions').delete().eq('user_id', memberUser.id);
    await service.from('questions').delete().eq('created_by', memberUser.id);
    await service.from('question_banks').delete().eq('created_by', memberUser.id);
    await service.from('flashcards').delete().eq('created_by', memberUser.id);
    await service.from('flashcard_decks').delete().eq('created_by', memberUser.id);
    await service.from('topics').delete().eq('created_by', memberUser.id);
    if (createdOrgId) await cleanupOrganizationDeep(createdOrgId);
    await service.auth.admin.deleteUser(memberUser.id).catch(() => {});
    await service.auth.admin.deleteUser(managerUser.id).catch(() => {});
  });

  it('fixture — the personal bank list reaches the personal bank in this session', async () => {
    const observed = await call(listBanks, `${BASE_URL}/api/v1/questions/banks?limit=100`);
    expect(observed.status, 'fixture: banks list must answer 200').toBe(200);
    expect(
      observed.body.includes(fixture.personal.bankId),
      'fixture is wrong: the personal banks list does not show the personal bank',
    ).toBe(true);
  });

  // ── view: decks ─────────────────────────────────────────────────────────
  it('personal scope — decks list — exclude+include', async () => {
    const observed = await call(listDecks, `${BASE_URL}/api/v1/flashcards/decks?limit=100`);
    expect(observed.status, 'decks list status').toBe(200);
    expectBothSides('decks list', observed.body, fixture.personal.deckId, fixture.org.deckId);
  });

  it('personal scope — deck detail — exclude+include', async () => {
    const personal = await call(
      detail(getDeck, fixture.personal.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.personal.deckId}`,
    );
    const org = await call(
      detail(getDeck, fixture.org.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.org.deckId}`,
    );
    expect(personal.status, 'deck detail personal status').toBe(200);
    expect([403, 404], 'deck detail must refuse the org deck').toContain(org.status);
    expectBothSides('deck detail', personal.body, fixture.personal.deckId, fixture.org.deckId);
    expect(org.body.includes(fixture.org.deckId), 'deck detail leaked the org deck id').toBe(false);
  });

  // ── view: cards ─────────────────────────────────────────────────────────
  it('personal scope — cards list — exclude+include', async () => {
    const observed = await call(listCards, `${BASE_URL}/api/v1/flashcards?limit=100`);
    expect(observed.status, 'cards list status').toBe(200);
    expectBothSides('cards list', observed.body, fixture.personal.cardId, fixture.org.cardId);
  });

  it('personal scope — card detail — exclude+include', async () => {
    const personal = await call(
      detail(getCard, fixture.personal.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.personal.cardId}`,
    );
    const org = await call(
      detail(getCard, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}`,
    );
    expect(personal.status, 'card detail personal status').toBe(200);
    expect([403, 404], 'card detail must refuse the org card').toContain(org.status);
    expectBothSides('card detail', personal.body, fixture.personal.cardId, fixture.org.cardId);
    expect(org.body.includes(fixture.org.cardId), 'card detail leaked the org card id').toBe(false);
  });

  // ── view: banks ─────────────────────────────────────────────────────────
  it('personal scope — banks list — exclude+include', async () => {
    const observed = await call(listBanks, `${BASE_URL}/api/v1/questions/banks?limit=100`);
    expect(observed.status, 'banks list status').toBe(200);
    expectBothSides('banks list', observed.body, fixture.personal.bankId, fixture.org.bankId);
  });

  it('personal scope — bank detail — exclude+include', async () => {
    const personal = await call(
      detail(getBank, fixture.personal.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.personal.bankId}`,
    );
    const org = await call(
      detail(getBank, fixture.org.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.org.bankId}`,
    );
    expect(personal.status, 'bank detail personal status').toBe(200);
    expect([403, 404], 'bank detail must refuse the org bank').toContain(org.status);
    expectBothSides('bank detail', personal.body, fixture.personal.bankId, fixture.org.bankId);
    expect(org.body.includes(fixture.org.bankId), 'bank detail leaked the org bank id').toBe(false);
  });

  it('personal scope — bank export — exclude+include', async () => {
    const personal = await call(
      detail(exportBank, fixture.personal.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.personal.bankId}/export?format=json`,
    );
    const org = await call(
      detail(exportBank, fixture.org.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.org.bankId}/export?format=json`,
    );
    expect(personal.status, 'bank export personal status').toBe(200);
    expect(
      personal.body.includes(`personal-question-${tag}`),
      'bank export is missing the personal question',
    ).toBe(true);
    expect([403, 404], 'bank export must refuse the org bank').toContain(org.status);
  });

  // ── view: questions ─────────────────────────────────────────────────────
  it('personal scope — questions list — exclude+include', async () => {
    const observed = await call(
      listQuestions,
      `${BASE_URL}/api/v1/questions?bankId=${fixture.personal.bankId}&limit=100`,
    );
    expect(observed.status, 'questions list status').toBe(200);
    expectBothSides(
      'questions list',
      observed.body,
      fixture.personal.questionId,
      fixture.org.questionId,
    );
  });

  it('personal scope — question usage — only personal items — read', async () => {
    const single = (id: string) =>
      call(detail(questionUsage, id), `${BASE_URL}/api/v1/questions/${id}/usage`);
    expect((await single(fixture.personal.questionId)).status, 'personal usage').toBe(200);
    expect((await single(fixture.org.questionId)).status, 'org usage').toBe(403);

    const batch = await call(questionUsageBatch, `${BASE_URL}/api/v1/questions/usage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: [fixture.personal.questionId, fixture.org.questionId] }),
    });
    expect(batch.status, 'batch usage status').toBe(200);
    expectBothSides(
      'question usage',
      batch.body,
      fixture.personal.questionId,
      fixture.org.questionId,
    );
  });

  it('personal scope — question detail — exclude+include', async () => {
    const personal = await call(
      detail(getQuestion, fixture.personal.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.personal.questionId}`,
    );
    const org = await call(
      detail(getQuestion, fixture.org.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.org.questionId}`,
    );
    expect(personal.status, 'question detail personal status').toBe(200);
    expect([403, 404], 'question detail must refuse the org question').toContain(org.status);
    expectBothSides(
      'question detail',
      personal.body,
      fixture.personal.questionId,
      fixture.org.questionId,
    );
    expect(
      org.body.includes(fixture.org.questionId),
      'question detail leaked the org question id',
    ).toBe(false);
  });

  // ── view: topics ────────────────────────────────────────────────────────
  it('personal scope — topics list — exclude+include', async () => {
    const observed = await call(listTopics, `${BASE_URL}/api/v1/topics?limit=100`);
    expect(observed.status, 'topics list status').toBe(200);
    expectBothSides('topics list', observed.body, fixture.personal.topicId, fixture.org.topicId);
  });

  it('personal scope — topic detail — exclude+include', async () => {
    const personal = await call(
      detail(getTopic, fixture.personal.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.personal.topicId}`,
    );
    const org = await call(
      detail(getTopic, fixture.org.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.org.topicId}`,
    );
    expect(personal.status, 'topic detail personal status').toBe(200);
    expect([403, 404], 'topic detail must refuse the org topic').toContain(org.status);
    expectBothSides('topic detail', personal.body, fixture.personal.topicId, fixture.org.topicId);
    expect(org.body.includes(fixture.org.topicId), 'topic detail leaked the org topic id').toBe(
      false,
    );
  });

  // ── view: aggregate reads ───────────────────────────────────────────────
  it('personal scope — search — exclude+include', async () => {
    const observed = await call(search, `${BASE_URL}/api/v1/search?q=${tag}&limit=50`);
    expect(observed.status, 'search status').toBe(200);
    expectBothSides('search', observed.body, fixture.personal.cardId, fixture.org.cardId);
  });

  it('personal scope — quiz build — exclude+include', async () => {
    const personal = await call(generateQuiz, `${BASE_URL}/api/v1/quiz/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bankId: fixture.personal.bankId,
        questionTypes: ['mcq'],
        questionCount: 1,
      }),
    });
    const org = await call(generateQuiz, `${BASE_URL}/api/v1/quiz/new`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bankId: fixture.org.bankId,
        questionTypes: ['mcq'],
        questionCount: 1,
      }),
    });
    expect(personal.status, 'quiz build personal status').toBe(201);
    expect([403, 404], 'quiz build must refuse the org bank').toContain(org.status);
    expectBothSides(
      'quiz build',
      personal.body,
      fixture.personal.questionId,
      fixture.org.questionId,
    );
  });

  // ── view: practice aggregates ───────────────────────────────────────────
  it('personal scope — practice due count — exclude+include', async () => {
    const observed = await call(
      practiceDueCount,
      `${BASE_URL}/api/v1/flashcards/practice/due/count`,
    );
    const body = asJson<Envelope<{ count: number }>>(JSON.parse(observed.body));
    expect(observed.status, 'practice due count status').toBe(200);
    expect
      .soft(
        body.data.count,
        `practice due count: expected only the personal due card (1), got ${body.data.count}`,
      )
      .toBe(1);
  });

  it('personal scope — practice due breakdown — exclude+include', async () => {
    const observed = await call(
      practiceDueBreakdown,
      `${BASE_URL}/api/v1/flashcards/practice/due/breakdown`,
    );
    const body = asJson<Envelope<{ total: number }>>(JSON.parse(observed.body));
    expect(observed.status, 'practice due breakdown status').toBe(200);
    expect
      .soft(
        body.data.total,
        `practice due breakdown: expected only the personal due card (1), got ${body.data.total}`,
      )
      .toBe(1);
    expectBothSides(
      'practice due breakdown',
      observed.body,
      fixture.personal.deckId,
      fixture.org.deckId,
    );
  });

  it('personal scope — practice new — exclude+include', async () => {
    const observed = await call(practiceNew, `${BASE_URL}/api/v1/flashcards/practice/new?limit=50`);
    expect(observed.status, 'practice new status').toBe(200);
    expectBothSides(
      'practice new',
      observed.body,
      fixture.personal.newCardId,
      fixture.org.newCardId,
    );
  });

  it('personal scope — practice review — exclude+include', async () => {
    const observed = await call(
      practiceReview,
      `${BASE_URL}/api/v1/flashcards/practice/review?limit=50`,
    );
    expect(observed.status, 'practice review status').toBe(200);
    expectBothSides('practice review', observed.body, fixture.personal.cardId, fixture.org.cardId);
  });

  it('personal scope — practice cards-stats — exclude+include', async () => {
    const observed = await call(
      practiceCardsStats,
      `${BASE_URL}/api/v1/flashcards/practice/cards-stats?limit=100`,
    );
    expect(observed.status, 'practice cards-stats status').toBe(200);
    expectBothSides(
      'practice cards-stats',
      observed.body,
      fixture.personal.cardId,
      fixture.org.cardId,
    );
  });

  it('personal scope — practice prepare — exclude+include', async () => {
    const observed = await call(practicePrepare, `${BASE_URL}/api/v1/flashcards/practice/prepare`);
    expect(observed.status, 'practice prepare status').toBe(200);
    expectBothSides('practice prepare', observed.body, fixture.personal.cardId, fixture.org.cardId);
  });

  it('personal scope — practice stats — exclude+include', async () => {
    const observed = await call(practiceStats, `${BASE_URL}/api/v1/flashcards/practice/stats`);
    const body = asJson<
      Envelope<{ totalPracticed: number; totalCardsReviewed: number; totalDue: number }>
    >(JSON.parse(observed.body));
    expect(observed.status, 'practice stats status').toBe(200);
    expect
      .soft(
        body.data.totalCardsReviewed,
        `practice stats: reviewed cards must count only the personal row (1), got ${body.data.totalCardsReviewed}`,
      )
      .toBe(1);
    expect
      .soft(
        body.data.totalDue,
        `practice stats: due cards must count only the personal row (1), got ${body.data.totalDue}`,
      )
      .toBe(1);
    expect
      .soft(
        body.data.totalPracticed,
        `practice stats: practiced cards must count only the personal row (1), got ${body.data.totalPracticed}`,
      )
      .toBe(1);
  });

  it('personal scope — student stats — exclude+include', async () => {
    const observed = await call(getStudentOverview, `${BASE_URL}/api/v1/stats/student/overview`);
    expect(observed.status, 'student stats status').toBe(200);
    expectBothSides('student stats', observed.body, fixture.personal.deckId, fixture.org.deckId);
  });

  it('personal scope — weak points — exclude+include', async () => {
    // The endpoint is the paid `stats.insights` surface.
    const { error: planError } = await service
      .from('profiles')
      .update({ personal_plan_key: 'max' })
      .eq('id', memberUser.id);
    if (planError) throw new Error(`[setup] plan update failed: ${planError.message}`);
    // A deck or topic is listed from five attempts up.
    for (const content of [fixture.personal, fixture.org]) {
      const { error } = await service
        .from('flashcard_topic_assignments')
        .insert({ flashcard_id: content.cardId, topic_id: content.topicId });
      if (error) throw new Error(`[setup] topic assignment failed: ${error.message}`);
      for (let attempt = 0; attempt < 5; attempt++) await insertPractice(content.cardId);
    }

    const observed = await call(getWeakPoints, `${BASE_URL}/api/v1/stats/weak-points`);

    expect(observed.status, 'weak points status').toBe(200);
    const { personal, org } = fixture;
    expectBothSides('weak decks', observed.body, personal.deckId, org.deckId);
    expectBothSides('weak topics', observed.body, personal.topicId, org.topicId);

    const underOrg = await call(getWeakPoints, `${BASE_URL}/api/v1/stats/weak-points`, undefined, {
      active_org_id: fixture.orgId,
    });
    expect(underOrg.status, 'weak points status under the org').toBe(200);
    expectBothSides('org weak decks', underOrg.body, org.deckId, personal.deckId);
    expectBothSides('org weak topics', underOrg.body, org.topicId, personal.topicId);

    // A personal card can sit in an org deck: the update does not check the target (#2084).
    const moveTo = async (deckId: string) => {
      const { error } = await service
        .from('flashcards')
        .update({ deck_id: deckId })
        .eq('id', personal.cardId);
      if (error) throw new Error(`[setup] card move failed: ${error.message}`);
    };
    await moveTo(org.deckId);
    try {
      const linked = await call(getWeakPoints, `${BASE_URL}/api/v1/stats/weak-points`);
      expect(linked.body.includes(org.deckId), 'org deck named through a personal card').toBe(
        false,
      );
    } finally {
      await moveTo(personal.deckId);
    }
  });

  it('personal scope — teacher stats — exclude+include', async () => {
    const observed = await call(getTeacherStats, `${BASE_URL}/api/v1/stats/teacher`);
    expect(observed.status, 'teacher stats status').toBe(200);
    const stats = asJson<Envelope<TeacherStatsAnswer>>(JSON.parse(observed.body)).data;

    // The personal answer is the caller's own NULL-org content (#1710): one
    // personal question and two personal cards. The org rows are another scope.
    expect
      .soft(
        stats.totalQuestions,
        `teacher stats: questions must count only the personal question, got ${stats.totalQuestions}`,
      )
      .toBe(1);
    expect
      .soft(
        stats.totalFlashcards,
        `teacher stats: cards must count only the personal cards, got ${stats.totalFlashcards}`,
      )
      .toBe(2);

    const subjectIds = stats.bySubject.map((row) => row.subjectId);
    expect(subjectIds, 'teacher stats is missing the personal bank').toContain(
      fixture.personal.bankId,
    );
    expect(subjectIds, 'teacher stats leaked the org bank').not.toContain(fixture.org.bankId);
    expect(observed.body.includes(fixture.org.bankId), 'teacher stats leaked the org bank id').toBe(
      false,
    );
    expect(
      observed.body.includes(fixture.org.questionId),
      'teacher stats leaked the org question id',
    ).toBe(false);
    // A personal scope has no organisation, so it has no roster and no problem list.
    expect(stats.subject.problematicQuestions, 'teacher stats: personal problem list').toEqual([]);
  });

  it('personal scope — practice settings — exclude+include', async () => {
    const observed = await call(
      practiceSettings,
      `${BASE_URL}/api/v1/flashcards/practice/settings`,
    );
    const body = asJson<Envelope<{ totalNewCards: number }>>(JSON.parse(observed.body));
    expect(observed.status, 'practice settings status').toBe(200);
    // The personal new card counts; the org new card must not (#1785).
    expect
      .soft(
        body.data.totalNewCards,
        `practice settings: new cards must count only the personal row (1), got ${body.data.totalNewCards}`,
      )
      .toBe(1);
  });

  it('personal scope — student stats — content counts exclude the org rows', async () => {
    const personal = await call(getStudentStats, `${BASE_URL}/api/v1/stats/student`);
    expect(personal.status, 'student stats personal status').toBe(200);
    const counts = asJson<Envelope<StudentStatsCounts>>(JSON.parse(personal.body)).data;
    // One personal deck, two personal cards (the fixture seeds a due card and a
    // new card), one personal question and one due review state per scope.
    expect
      .soft(
        counts.totalDecks,
        `student stats: decks must count only the personal deck, got ${counts.totalDecks}`,
      )
      .toBe(1);
    expect
      .soft(
        counts.totalFlashcards,
        `student stats: cards must count only the personal cards, got ${counts.totalFlashcards}`,
      )
      .toBe(2);
    expect
      .soft(
        counts.totalQuestionsCreated,
        `student stats: questions must count only the personal question, got ${counts.totalQuestionsCreated}`,
      )
      .toBe(1);
    expect
      .soft(
        counts.dueToday,
        `student stats: due must count only the personal card, got ${counts.dueToday}`,
      )
      .toBe(1);
    expect(personal.body.includes(fixture.org.deckId), 'student stats leaked the org deck id').toBe(
      false,
    );
    expect(personal.body.includes(fixture.org.cardId), 'student stats leaked the org card id').toBe(
      false,
    );
    expect(
      personal.body.includes(fixture.org.questionId),
      'student stats leaked the org question id',
    ).toBe(false);

    const org = await call(getStudentStats, `${BASE_URL}/api/v1/stats/student`, undefined, {
      active_org_id: fixture.orgId,
    });
    expect(org.status, 'student stats org status').toBe(200);
    const orgCounts = asJson<Envelope<StudentStatsCounts>>(JSON.parse(org.body)).data;
    // The org due count is the practice queue's answer for the active org, not
    // every review state the caller has (#1815): the personal due card is out.
    const orgPractice = await call(
      practiceDueCount,
      `${BASE_URL}/api/v1/flashcards/practice/due/count`,
      undefined,
      { active_org_id: fixture.orgId },
    );
    const orgPracticeCount = asJson<Envelope<{ count: number }>>(JSON.parse(orgPractice.body)).data;
    expect(orgPractice.status, 'practice due count org status').toBe(200);
    expect(orgCounts.totalDecks, 'org scope: decks').toBe(1);
    expect(orgCounts.totalFlashcards, 'org scope: cards').toBe(2);
    expect(orgCounts.totalQuestionsCreated, 'org scope: questions').toBe(1);
    expect(orgCounts.dueToday, 'org scope: due reviews').toBe(1);
    expect(orgCounts.dueToday, 'org scope: the dashboard matches the practice queue').toBe(
      orgPracticeCount.count,
    );
  });

  it('personal scope — card practice stats — exclude+include', async () => {
    const personal = await call(
      detail(cardPracticeStats, fixture.personal.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.personal.cardId}/practice/stats`,
    );
    const org = await call(
      detail(cardPracticeStats, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}/practice/stats`,
    );
    const orgScope = await call(
      detail(cardPracticeStats, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}/practice/stats`,
      undefined,
      { active_org_id: fixture.orgId },
    );
    expect(personal.status, 'card practice stats personal status').toBe(200);
    expect(
      personal.body.includes(fixture.personal.cardId),
      'card practice stats is missing the personal card',
    ).toBe(true);
    expect([403, 404], 'card practice stats must refuse the org card').toContain(org.status);
    expect(
      org.body.includes(fixture.org.cardId),
      'card practice stats leaked the org card id',
    ).toBe(false);
    expect(orgScope.status, 'the org scope must still serve its own card').toBe(200);
  });

  it('personal scope — card practice log — exclude+include', async () => {
    const before = await practiceCount(fixture.org.cardId);

    const org = await call(
      detail(logCardPractice, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}/practice`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wasCorrect: true }),
      },
    );
    const after = await practiceCount(fixture.org.cardId);

    expect([403, 404], 'card practice log must refuse the org card').toContain(org.status);
    expect(org.body.includes(fixture.org.cardId), 'card practice log leaked the org card id').toBe(
      false,
    );
    expect(after, 'a refused log must write no practice row').toBe(before);

    const personal = await call(
      detail(logCardPractice, fixture.personal.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.personal.cardId}/practice`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wasCorrect: true }),
      },
    );
    expect(personal.status, 'card practice log personal status').toBe(201);
    expect(
      personal.body.includes(fixture.personal.cardId),
      'card practice log is missing the personal card',
    ).toBe(true);
  });

  it('personal scope — batch practice — per item refusal — exclude+include', async () => {
    const personalBefore = await practiceCount(fixture.personal.cardId);
    const orgBefore = await practiceCount(fixture.org.cardId);

    const observed = await call(
      batchAction('practice'),
      `${BASE_URL}/api/v1/flashcards/batch/practice`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'review',
          items: [
            { flashcardId: fixture.personal.cardId, wasCorrect: true, confidenceLevel: 3 },
            { flashcardId: fixture.org.cardId, wasCorrect: true, confidenceLevel: 3 },
          ],
        }),
      },
    );

    // A non-2xx would make the session client re-queue the whole batch, so the
    // refusal is per item and the batch still succeeds.
    expect(observed.status, 'batch practice status').toBe(200);
    expect(
      observed.body.includes(fixture.personal.cardId),
      'batch practice is missing the personal card',
    ).toBe(true);
    expect(
      observed.body.includes(fixture.org.cardId),
      'batch practice leaked the org card id',
    ).toBe(false);
    expect(await practiceCount(fixture.personal.cardId), 'the readable card must be written').toBe(
      personalBefore + 1,
    );
    expect(
      await practiceCount(fixture.org.cardId),
      'the unreadable card must write no practice row',
    ).toBe(orgBefore);
  });

  it('personal scope — batch practice — unreadable and missing ids answer alike', async () => {
    const missingId = randomUUID();

    const orgBefore = await practiceCount(fixture.org.cardId);
    const unreadable = await sendBatchPractice(fixture.org.cardId);
    const missing = await sendBatchPractice(missingId);

    // Same status and same body: the answer cannot separate a card from another
    // scope from a card that does not exist.
    expect(unreadable.status, 'unreadable card status').toBe(200);
    expect(missing.status, 'missing card status').toBe(200);
    expect(unreadable.body, 'unreadable and missing ids must answer alike').toBe(missing.body);
    expect(
      await practiceCount(fixture.org.cardId),
      'an unreadable id must write no practice row',
    ).toBe(orgBefore);
  });

  it('personal scope — practice reset — only personal progress — write', async () => {
    expect(await resetDeck(fixture.org.deckId), 'the org deck is not in this scope').toBe(0);
    expect(await resetDeck(fixture.personal.deckId), 'the personal deck resets').toBe(1);

    // The later cases read this state.
    await insertReviewState(fixture.personal.cardId, new Date(Date.now() - 60_000).toISOString());
  });

  // ── edit: create ────────────────────────────────────────────────────────
  it('personal scope — deck create — write', async () => {
    const observed = await call(createDeck, `${BASE_URL}/api/v1/flashcards/decks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `created-deck-${tag}` }),
    });
    expect(observed.status, 'deck create status').toBe(201);
    const created = asJson<Envelope<{ id: string }>>(JSON.parse(observed.body)).data;
    expect(
      await organizationOf('flashcard_decks', created.id),
      'deck create must land in a NULL-org row',
    ).toBeNull();
  });

  it('personal scope — card create — write', async () => {
    const observed = await call(createCard, `${BASE_URL}/api/v1/flashcards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deckId: fixture.personal.deckId,
        front: `created-card-${tag}`,
        back: 'back',
      }),
    });
    expect(observed.status, 'card create status').toBe(201);
    const created = asJson<Envelope<{ id: string }>>(JSON.parse(observed.body)).data;
    expect(
      await organizationOf('flashcards', created.id),
      'card create must land in a NULL-org row',
    ).toBeNull();
  });

  it('personal scope — bank create — write', async () => {
    const observed = await call(createBank, `${BASE_URL}/api/v1/questions/banks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `created-bank-${tag}` }),
    });
    expect(observed.status, 'bank create status').toBe(201);
    const created = asJson<Envelope<{ id: string }>>(JSON.parse(observed.body)).data;
    expect(
      await organizationOf('question_banks', created.id),
      'bank create must land in a NULL-org row',
    ).toBeNull();
  });

  it('personal scope — question create — write', async () => {
    const observed = await call(createQuestion, `${BASE_URL}/api/v1/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bankId: fixture.personal.bankId,
        type: 'mcq',
        content: `created-question-${tag}`,
        explanation: QUESTION_EXPLANATION,
        answers: [
          { content: 'a', isCorrect: true, orderIndex: 0 },
          { content: 'b', isCorrect: false, orderIndex: 1 },
        ],
      }),
    });
    expect(observed.status, 'question create status').toBe(201);
    const created = asJson<Envelope<{ id: string }>>(JSON.parse(observed.body)).data;
    expect(
      await organizationOf('questions', created.id),
      'question create must land in a NULL-org row',
    ).toBeNull();
  });

  it('personal scope — topic create — write', async () => {
    const observed = await call(createTopic, `${BASE_URL}/api/v1/topics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `created-topic-${tag}` }),
    });
    expect(observed.status, 'topic create status').toBe(201);
    const created = asJson<Envelope<{ id: string }>>(JSON.parse(observed.body)).data;
    expect(
      await organizationOf('topics', created.id),
      'topic create must land in a NULL-org row',
    ).toBeNull();
  });

  // ── edit: update personal ───────────────────────────────────────────────
  it('personal scope — deck update personal — write', async () => {
    const observed = await call(
      detail(updateDeck, fixture.personal.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.personal.deckId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `renamed-personal-deck-${tag}` }),
      },
    );
    expect(observed.status, 'deck update personal status').toBe(200);
    expect(
      await organizationOf('flashcard_decks', fixture.personal.deckId),
      'personal deck update must keep a NULL org',
    ).toBeNull();
  });

  it('personal scope — card update personal — write', async () => {
    const observed = await call(
      detail(updateCard, fixture.personal.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.personal.cardId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: `renamed-personal-card-${tag}` }),
      },
    );
    expect(observed.status, 'card update personal status').toBe(200);
    expect(
      await organizationOf('flashcards', fixture.personal.cardId),
      'personal card update must keep a NULL org',
    ).toBeNull();
  });

  it('personal scope — bank update personal — write', async () => {
    const observed = await call(
      detail(updateBank, fixture.personal.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.personal.bankId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `renamed-personal-bank-${tag}` }),
      },
    );
    expect(observed.status, 'bank update personal status').toBe(200);
    expect(
      await organizationOf('question_banks', fixture.personal.bankId),
      'personal bank update must keep a NULL org',
    ).toBeNull();
  });

  it('personal scope — question update personal — write', async () => {
    const observed = await call(
      detail(updateQuestion, fixture.personal.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.personal.questionId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `renamed-personal-question-${tag}` }),
      },
    );
    expect(observed.status, 'question update personal status').toBe(200);
    expect(
      await organizationOf('questions', fixture.personal.questionId),
      'personal question update must keep a NULL org',
    ).toBeNull();
  });

  it('personal scope — topic update personal — write', async () => {
    const observed = await call(
      detail(updateTopic, fixture.personal.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.personal.topicId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `renamed-personal-topic-${tag}` }),
      },
    );
    expect(observed.status, 'topic update personal status').toBe(200);
    expect(
      await organizationOf('topics', fixture.personal.topicId),
      'personal topic update must keep a NULL org',
    ).toBeNull();
  });

  // ── edit: update org ────────────────────────────────────────────────────
  it('personal scope — deck update org — write', async () => {
    const observed = await call(
      detail(updateDeck, fixture.org.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.org.deckId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `hijacked-org-deck-${tag}` }),
      },
    );
    expect([403, 404], 'deck update must refuse the org deck').toContain(observed.status);
    expect(
      await organizationOf('flashcard_decks', fixture.org.deckId),
      'org deck update must leave the row in its org',
    ).toBe(fixture.orgId);
  });

  it('personal scope — card update org — write', async () => {
    const observed = await call(
      detail(updateCard, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ front: `hijacked-org-card-${tag}` }),
      },
    );
    expect([403, 404], 'card update must refuse the org card').toContain(observed.status);
    expect(
      await organizationOf('flashcards', fixture.org.cardId),
      'org card update must leave the row in its org',
    ).toBe(fixture.orgId);
  });

  it('personal scope — bank update org — write', async () => {
    const observed = await call(
      detail(updateBank, fixture.org.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.org.bankId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `hijacked-org-bank-${tag}` }),
      },
    );
    expect([403, 404], 'bank update must refuse the org bank').toContain(observed.status);
    expect(
      await organizationOf('question_banks', fixture.org.bankId),
      'org bank update must leave the row in its org',
    ).toBe(fixture.orgId);
  });

  it('personal scope — question update org — write', async () => {
    const observed = await call(
      detail(updateQuestion, fixture.org.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.org.questionId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `hijacked-org-question-${tag}` }),
      },
    );
    expect([403, 404], 'question update must refuse the org question').toContain(observed.status);
    expect(
      await organizationOf('questions', fixture.org.questionId),
      'org question update must leave the row in its org',
    ).toBe(fixture.orgId);
  });

  it('personal scope — topic update org — write', async () => {
    const observed = await call(
      detail(updateTopic, fixture.org.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.org.topicId}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `hijacked-org-topic-${tag}` }),
      },
    );
    expect([403, 404], 'topic update must refuse the org topic').toContain(observed.status);
    expect(
      await organizationOf('topics', fixture.org.topicId),
      'org topic update must leave the row in its org',
    ).toBe(fixture.orgId);
  });

  // ── delete personal ─────────────────────────────────────────────────────
  it('personal scope — question delete personal — write', async () => {
    const observed = await call(
      detail(deleteQuestion, fixture.personal.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.personal.questionId}`,
      { method: 'DELETE' },
    );
    expect(observed.status, 'question delete personal status').toBe(200);
    const { data } = await service
      .from('questions')
      .select('status')
      .eq('id', fixture.personal.questionId)
      .maybeSingle();
    expect(data?.status, 'deleted personal question must be soft-deleted').toBe('deleted');
  });

  it('personal scope — bank delete personal — write', async () => {
    const observed = await call(
      detail(deleteBank, fixture.personal.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.personal.bankId}`,
      { method: 'DELETE' },
    );
    expect(observed.status, 'bank delete personal status').toBe(200);
    expect(
      await exists('question_banks', fixture.personal.bankId),
      'personal bank must be gone after delete',
    ).toBe(false);
  });

  it('personal scope — card delete personal — write', async () => {
    const observed = await call(
      detail(deleteCard, fixture.personal.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.personal.cardId}`,
      { method: 'DELETE' },
    );
    expect(observed.status, 'card delete personal status').toBe(200);
    expect(
      await exists('flashcards', fixture.personal.cardId),
      'personal card must be gone after delete',
    ).toBe(false);
  });

  it('personal scope — deck delete personal — write', async () => {
    const observed = await call(
      detail(deleteDeck, fixture.personal.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.personal.deckId}`,
      { method: 'DELETE' },
    );
    expect(observed.status, 'deck delete personal status').toBe(200);
    expect(
      await exists('flashcard_decks', fixture.personal.deckId),
      'personal deck must be gone after delete',
    ).toBe(false);
  });

  it('personal scope — topic delete personal — write', async () => {
    const observed = await call(
      detail(deleteTopic, fixture.personal.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.personal.topicId}`,
      { method: 'DELETE' },
    );
    expect(observed.status, 'topic delete personal status').toBe(200);
    expect(
      await exists('topics', fixture.personal.topicId),
      'personal topic must be gone after delete',
    ).toBe(false);
  });

  // ── delete org ──────────────────────────────────────────────────────────
  it('personal scope — question delete org — write', async () => {
    const observed = await call(
      detail(deleteQuestion, fixture.org.questionId),
      `${BASE_URL}/api/v1/questions/${fixture.org.questionId}`,
      { method: 'DELETE' },
    );
    expect([403, 404], 'question delete must refuse the org question').toContain(observed.status);
    expect(
      await exists('questions', fixture.org.questionId),
      'org question must survive a personal delete',
    ).toBe(true);
  });

  it('personal scope — bank delete org — write', async () => {
    const observed = await call(
      detail(deleteBank, fixture.org.bankId),
      `${BASE_URL}/api/v1/questions/banks/${fixture.org.bankId}`,
      { method: 'DELETE' },
    );
    expect([403, 404], 'bank delete must refuse the org bank').toContain(observed.status);
    expect(
      await exists('question_banks', fixture.org.bankId),
      'org bank must survive a personal delete',
    ).toBe(true);
  });

  it('personal scope — card delete org — write', async () => {
    const observed = await call(
      detail(deleteCard, fixture.org.cardId),
      `${BASE_URL}/api/v1/flashcards/${fixture.org.cardId}`,
      { method: 'DELETE' },
    );
    expect([403, 404], 'card delete must refuse the org card').toContain(observed.status);
    expect(
      await exists('flashcards', fixture.org.cardId),
      'org card must survive a personal delete',
    ).toBe(true);
  });

  it('personal scope — deck delete org — write', async () => {
    const observed = await call(
      detail(deleteDeck, fixture.org.deckId),
      `${BASE_URL}/api/v1/flashcards/decks/${fixture.org.deckId}`,
      { method: 'DELETE' },
    );
    expect([403, 404], 'deck delete must refuse the org deck').toContain(observed.status);
    expect(
      await exists('flashcard_decks', fixture.org.deckId),
      'org deck must survive a personal delete',
    ).toBe(true);
  });

  it('personal scope — topic delete org — write', async () => {
    const observed = await call(
      detail(deleteTopic, fixture.org.topicId),
      `${BASE_URL}/api/v1/topics/${fixture.org.topicId}`,
      { method: 'DELETE' },
    );
    expect([403, 404], 'topic delete must refuse the org topic').toContain(observed.status);
    expect(
      await exists('topics', fixture.org.topicId),
      'org topic must survive a personal delete',
    ).toBe(true);
  });
});

describe('personal scope route inventory guard (#1711)', () => {
  it('every content route is in the inventory or exempt with a reason and an issue', () => {
    const routes = deriveContentRoutes();
    expect(routes.length, 'no content routes derived; the filesystem layout moved').toBeGreaterThan(
      0,
    );

    const uncovered = routes.filter(
      (route) => !INVENTORY_ROUTES.has(route) && EXEMPT[route] === undefined,
    );
    expect(uncovered, 'content routes missing from the inventory and the exemption list').toEqual(
      [],
    );

    const both = routes.filter(
      (route) => INVENTORY_ROUTES.has(route) && EXEMPT[route] !== undefined,
    );
    expect(both, 'routes cannot be both covered and exempt').toEqual([]);

    // A listed route must be exercised by a case in this file: the inventory is
    // a claim about coverage, and a row no case calls is a claim about the list.
    const unexercised = [...INVENTORY_ROUTES].filter((route) => !EXERCISED_ROUTES.has(route));
    expect(unexercised, 'inventory rows no case exercises').toEqual([]);

    for (const [route, exemption] of Object.entries(EXEMPT)) {
      expect(exemption.reason.length, `${route}: exemption needs a reason`).toBeGreaterThan(0);
      expect(exemption.issue, `${route}: exemption needs an issue number`).toMatch(/^#\d+$/);
      expect(routes, `${route}: stale exemption, the route no longer exists`).toContain(route);
    }

    // A new exemption must be a deliberate edit: the count is the tripwire.
    expect(
      Object.keys(EXEMPT).length,
      'exemption count changed; update EXPECTED_EXEMPTIONS deliberately',
    ).toBe(EXPECTED_EXEMPTIONS);
  });
});
