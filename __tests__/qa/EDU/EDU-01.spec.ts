import type { Locator, Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { FIXTURE_EXPLANATION } from '#test/helpers/question-text';
import { expect, loadTenant, loginAs, tenantUser, test } from '#test/qa/fixtures/tenant';

/**
 * EDU-01 — Pulpit nauczyciela (/edu).
 *
 * Case: open `/edu`; check the four headline cards („Łączna liczba pytań”,
 * „Fiszki”, „Studenci”, „Podejścia (30 dni)”); check the dashboard sections
 * („Wyniki grup”, „Ostatnia aktywność”, „Pytania do przeglądu”, „Pierwsze
 * kroki”); use the quick actions („Utwórz pytanie”, „Utwórz fiszkę”) and check
 * that each opens its own view. Every number must agree with the teacher's own
 * data; a section shows data or its documented empty state, never an error.
 *
 * The v1.3 case named five cards („Testy”, „Podejścia studentów”, „Średni
 * wynik”) and four quick actions („Zaproś studentów”, „Utwórz test”). That
 * layout is gone: #292 removed the classroom flow, and #654 shipped the
 * dashboard asserted here (group performance, activity feed, problem
 * questions). The reconciled expectations live in `qa/cases/EDU-01.md`.
 *
 * Tenant: `__tests__/qa/profiles/EDU-01.json` — the `content` shape (one
 * organization, the default group `G1`, manager/teacher/student) with the
 * teacher alone on the personal `pro` plan. `stats.insights` is
 * `personalPortable` and no organization plan this tenant holds carries it, so
 * the two gated sections („Wyniki grup”, „Ostatnia aktywność”) render their
 * body instead of the plan card, and the „Studenci”/„Podejścia” cards show
 * numbers instead of a dash. Seed:
 *
 *   bun run env:run -- bun scripts/qa-tenant.ts EDU-01 --fresh --attempts 1 --repeats 1
 *
 * Walk (2026-11-28, `test/qa-EDU-01` @ 57d411987, app :3000):
 * 1. The breadcrumb renders „Panel Nauczyciela” and the page answers 200; it
 *    has no `h1` — the section titles are the page's `h2`s.
 * 2. A fresh tenant: 0 questions, 0 flashcards, 3 org members and one default
 *    group. The cards show 0 / 0 / 1 / 0 („Studenci” is the group totals'
 *    distinct learners — the student, not all three members) and the cards
 *    track the product API exactly.
 * 3. „Wyniki grup” lists `G1` with 1 student and 0 attempts, plus „Brak
 *    ukończonych podejść w ostatnich 30 dniach.” above the table; „Ostatnia
 *    aktywność” shows „Nic się jeszcze nie wydarzyło.”; „Pytania do przeglądu”
 *    shows „Żadne pytanie nie wymaga teraz uwagi.” (the three questions the
 *    spec creates have no answers, below the three-answer floor).
 * 4. „Następne kroki” becomes „Wszystko gotowe” once the tenant has content, a
 *    class and a student member — all three true here, because the spec creates
 *    the content before it reads the card.
 * 5. The quick actions point at `/edu/questions` and `/edu/flashcards`; each
 *    target lists the bank/deck the spec created through the API.
 *
 * Mutation (proves this spec can fail): in `apps/web/src/app/(frontend)/edu/
 * page.tsx` replace `stats?.totalQuestions ?? 0` with `0`; the questions card
 * then renders 0 while the API (and the spec's expectation) says 3, and the
 * „Łączna liczba pytań” assertion fails with `Expected: "3" Received: "0"`.
 * The test axis is `stats.totalQuestions === QUESTION_COUNT`: dropping the
 * question-creation loop turns it red with `Expected: 3 Received: 0`, so the
 * card cannot pass by comparing 0 with 0. Both observed on 2026-11-28.
 */

const CASE = 'EDU-01';
const TENANT = loadTenant(CASE);

/** The dashboard's 30-day window, mirrored from the page (`RESULT_DAYS`). */
const RESULT_DAYS = 30;

/** Content the spec creates through the product API, and expects the cards to count. */
const QUESTION_COUNT = 3;
const CARD_COUNT = 2;

/** Names scoped to this case, so a rerun can delete exactly its own rows. */
const BANK_NAME = 'EDU-01 bank';
const DECK_NAME = 'EDU-01 talia';

/** Polish copy from `EduOverviewPage` / `NextSteps` (pl.json). */
const COPY = {
  breadcrumb: 'Panel Nauczyciela',
  totalQuestions: 'Łączna liczba pytań',
  flashcards: 'Fiszki',
  students: 'Studenci',
  completed: 'Podejścia (30 dni)',
  groupPerformance: 'Wyniki grup',
  activityFeed: 'Ostatnia aktywność',
  problemQuestions: 'Pytania do przeglądu',
  noCompletedAttempts: 'Brak ukończonych podejść w ostatnich 30 dniach.',
  feedEmpty: 'Nic się jeszcze nie wydarzyło.',
  problemEmpty: 'Żadne pytanie nie wymaga teraz uwagi.',
  loadError: 'Nie udało się wczytać danych.',
  /** The plan card the two gated sections show without `stats.insights`. */
  locked: 'Analizy i słabe punkty',
  createQuestion: 'Utwórz pytanie',
  createFlashcard: 'Utwórz fiszkę',
  checklistTitle: 'Następne kroki',
  checklistClass: 'Utwórz klasę',
  checklistMaterial: 'Dodaj swój materiał',
  checklistInvite: 'Zaproś studentów',
  checklistDone: 'Wszystko gotowe',
  checklistDoneDesc: 'Wszystkie kroki są wykonane. Możesz ukryć tę listę.',
  notFound: 'Nie znaleziono strony',
} as const;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface TeacherStats {
  totalQuestions: number;
  totalFlashcards: number;
}

/** `/api/v1/me/entitlements` echoes the organization it resolved for. */
interface Entitlements {
  orgId: string | null;
  entitlements: string[];
}

interface GroupRow {
  groupId: string;
  groupName: string;
  students: number;
  completedAttempts: number;
}

interface GroupPerformance {
  groups: GroupRow[];
  totals: { students: number; completedAttempts: number };
}

interface GroupListRow {
  id: string;
  name: string;
  memberCount: number;
}

interface GroupMemberRow {
  userId: string;
  role: 'teacher' | 'member';
}

interface QuestionRow {
  id: string;
  content: string;
}

interface BankRow {
  id: string;
  name: string;
}

interface DeckRow {
  id: string;
  name: string;
}

/** `GET` an endpoint as the signed-in teacher and unwrap the response envelope. */
async function getData<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok(), `GET ${url} → ${response.status()} ${await response.text()}`).toBe(true);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `GET ${url} success flag`).toBe(true);
  return body.data;
}

/** `POST` a JSON body and unwrap the response envelope. */
async function postData<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.post(url, { data, timeout: 15_000 });
  expect(response.status(), `POST ${url} → ${response.status()} ${await response.text()}`).toBe(
    201,
  );
  return (await json<ApiEnvelope<T>>(response)).data;
}

/** The teacher's own question banks (`owner=mine`: the list is org-readable too). */
async function listBanks(page: Page): Promise<BankRow[]> {
  return (await getData<{ items: BankRow[] }>(page, '/api/v1/questions/banks?limit=100&owner=mine'))
    .items;
}

/** The teacher's own decks, the list `/edu/flashcards` renders. */
async function listDecks(page: Page): Promise<DeckRow[]> {
  return (
    await getData<{ items: DeckRow[] }>(
      page,
      '/api/v1/flashcards/decks?sortBy=created_at&sortOrder=desc&limit=100',
    )
  ).items;
}

/**
 * Drop this case's own rows, so the run starts from the same numbers whatever a
 * previous run left behind: deleting the bank cascades its questions and
 * deleting the deck cascades its cards. Nothing else is touched.
 */
async function resetContent(page: Page): Promise<void> {
  for (const bank of (await listBanks(page)).filter((row) => row.name === BANK_NAME)) {
    const response = await page.request.delete(`/api/v1/questions/banks/${bank.id}`);
    expect(response.ok(), `DELETE questions/banks/${bank.id} → ${response.status()}`).toBe(true);
  }
  for (const deck of (await listDecks(page)).filter((row) => row.name === DECK_NAME)) {
    const response = await page.request.delete(`/api/v1/flashcards/decks/${deck.id}`);
    expect(response.ok(), `DELETE flashcards/decks/${deck.id} → ${response.status()}`).toBe(true);
  }
}

/**
 * A `StatCard`'s title is a `<p>`; the group table's „Studenci”/„Podejścia”
 * column labels are `<th>` cells, so filtering on `p` names the card alone.
 */
function statTitle(page: Page, title: string): Locator {
  return page.locator('p').filter({ hasText: new RegExp(`^${escapeRegExp(title)}$`) });
}

/** The card's value line: the `<p>` after its title inside the same block. */
function statValue(page: Page, title: string): Locator {
  return statTitle(page, title).locator('..').locator('p').nth(1);
}

/** A dashboard card, matched by the heading it renders (the sections are `h2`s). */
function cardWithHeading(page: Page, name: string): Locator {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test.describe('@case:EDU-01 @area:EDU @prio:P2 teacher dashboard', () => {
  test('shows the four totals from the API and every dashboard section', async ({ page }) => {
    test.setTimeout(150_000);

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const { group } = TENANT;
    if (!group) throw new Error(`tenant ${CASE} needs the content profile (org and default group)`);
    const teacher = tenantUser(TENANT, 'teacher');
    const student = tenantUser(TENANT, 'student');

    await loginAs(page, TENANT, 'teacher', { locale: 'pl', waitFor: /\/edu$/ });

    // --- Step 1: /edu answers 200 and renders the „Panel Nauczyciela” crumb ---
    const document = await page.goto('/edu');
    expect(document?.status(), 'GET /edu').toBe(200);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    await expect(
      page.locator('[data-slot="breadcrumb-page"]'),
      'the breadcrumb names the teacher dashboard',
    ).toHaveText(COPY.breadcrumb);

    // Precondition of the two gated sections: the teacher holds `stats.insights`,
    // so they render their body and the cards show numbers, not the plan card.
    const entitlements = await getData<Entitlements>(page, '/api/v1/me/entitlements');
    expect(entitlements.orgId, 'the entitlements resolve for the tenant organization').toBe(
      TENANT.org!.id,
    );
    expect(entitlements.entitlements, 'the personal plan carries the dashboard insights').toContain(
      'stats.insights',
    );

    // --- The tenant's own numbers, before and after the content this spec adds ---
    await resetContent(page);

    const before = await getData<TeacherStats>(page, '/api/v1/stats/teacher');
    expect(
      { questions: before.totalQuestions, flashcards: before.totalFlashcards },
      'a fresh tenant starts with no content of its own',
    ).toEqual({ questions: 0, flashcards: 0 });

    const bank = await postData<BankRow>(page, '/api/v1/questions/banks', { name: BANK_NAME });
    for (let index = 1; index <= QUESTION_COUNT; index++) {
      await postData<QuestionRow>(page, '/api/v1/questions', {
        bankId: bank.id,
        type: 'mcq',
        content: `${BANK_NAME} ${index}`,
        explanation: FIXTURE_EXPLANATION,
        answers: [
          { content: `Odpowiedź A${index}`, isCorrect: true, orderIndex: 0 },
          { content: `Odpowiedź B${index}`, isCorrect: false, orderIndex: 1 },
        ],
      });
    }

    const deck = await postData<DeckRow>(page, '/api/v1/flashcards/decks', { name: DECK_NAME });
    for (let index = 1; index <= CARD_COUNT; index++) {
      await postData(page, '/api/v1/flashcards', {
        deckId: deck.id,
        front: `${DECK_NAME} przód ${index}`,
        back: `tył ${index}`,
      });
    }

    const stats = await getData<TeacherStats>(page, '/api/v1/stats/teacher');
    expect(stats.totalQuestions, 'the teacher now owns the created questions').toBe(QUESTION_COUNT);
    expect(stats.totalFlashcards, 'the teacher now owns the created flashcards').toBe(CARD_COUNT);

    const performance = await getData<GroupPerformance>(
      page,
      `/api/v1/stats/teacher/groups?days=${RESULT_DAYS}`,
    );
    // The card's „Studenci” is the distinct learner count: agree it with the
    // tenant's own group roster, so a totals bug (counting the teacher, or every
    // org member) fails here and not only against itself.
    const groups = await getData<GroupListRow[]>(page, '/api/v1/organization/groups');
    expect(
      groups.map((row) => row.id),
      'the tenant has exactly its default group',
    ).toEqual([group.id]);
    const roster = await getData<GroupMemberRow[]>(
      page,
      `/api/v1/organization/groups/${group.id}/members`,
    );
    // „Studenci” is the distinct learner count of the teacher's groups: the group
    // members with the group role `member`, the caller excluded. The seed enrols
    // one student, so the number is the seeded student and nothing else — a total
    // that counted the teacher or every org member fails here.
    const learnerIds = roster
      .filter((row) => row.role === 'member' && row.userId !== teacher.id)
      .map((row) => row.userId);
    expect(learnerIds, 'the tenant’s only learner is the seeded student').toEqual([student.id]);
    expect(performance.totals.students, 'the totals count the group’s learners').toBe(
      learnerIds.length,
    );
    expect(performance.totals.completedAttempts, 'a fresh tenant has no completed attempts').toBe(
      0,
    );

    // Reload: every number below is read from a fresh fetch, not from the state
    // the creation calls left in the client.
    await page.goto('/edu');

    // --- Step 2: the four cards, each equal to the product API ---
    await expect(statValue(page, COPY.totalQuestions), '„Łączna liczba pytań”').toHaveText(
      String(stats.totalQuestions),
    );
    await expect(statValue(page, COPY.flashcards), '„Fiszki”').toHaveText(
      String(stats.totalFlashcards),
    );
    await expect(statValue(page, COPY.students), '„Studenci”').toHaveText(
      String(performance.totals.students),
    );
    await expect(statValue(page, COPY.completed), '„Podejścia (30 dni)”').toHaveText(
      String(performance.totals.completedAttempts),
    );

    // --- Step 3: the #654 sections, with data or the documented empty state ---
    const groupCard = cardWithHeading(page, COPY.groupPerformance);
    await expect(groupCard, '„Wyniki grup” renders its body').toBeVisible();
    const groupRow = groupCard
      .locator('tbody tr')
      .filter({ has: page.getByText(group.name, { exact: true }) });
    await expect(groupRow, 'the tenant group is a row').toHaveCount(1);
    const row = performance.groups.find((entry) => entry.groupId === group.id);
    expect(row, 'the group performance payload holds the tenant group').toBeDefined();
    await expect(groupRow.locator('td').nth(1), 'the row counts its learners').toHaveText(
      String(row!.students),
    );
    await expect(groupRow.locator('td').nth(2), 'the row counts its attempts').toHaveText(
      String(row!.completedAttempts),
    );
    await expect(groupCard, 'no attempts in the window is said in words').toContainText(
      COPY.noCompletedAttempts,
    );

    const feedCard = cardWithHeading(page, COPY.activityFeed);
    await expect(feedCard, '„Ostatnia aktywność” renders its body').toBeVisible();
    await expect(feedCard, 'a tenant without attempts has nothing to report').toContainText(
      COPY.feedEmpty,
    );

    const problemCard = cardWithHeading(page, COPY.problemQuestions);
    await expect(problemCard, '„Pytania do przeglądu” renders its body').toBeVisible();
    await expect(
      problemCard,
      'questions without answers stay below the review floor',
    ).toContainText(COPY.problemEmpty);

    for (const card of [groupCard, feedCard, problemCard]) {
      await expect(card, 'a section never shows the load error').not.toContainText(COPY.loadError);
      await expect(card, 'the entitled sections do not show the plan card').not.toContainText(
        COPY.locked,
      );
    }

    // --- Step 3: the onboarding checklist reflects this tenant's progress ---
    const checklist = page.locator('[data-slot="card"]').filter({ hasText: COPY.checklistClass });
    await expect(checklist, 'the checklist is on the dashboard').toBeVisible();
    for (const step of [COPY.checklistClass, COPY.checklistMaterial, COPY.checklistInvite]) {
      await expect(checklist, `the checklist lists „${step}”`).toContainText(step);
    }
    // The tenant has its class, the content created above and a student member: every step is done.
    await expect(checklist, 'all three steps are complete').toContainText(COPY.checklistDone);
    await expect(checklist).toContainText(COPY.checklistDoneDesc);

    // --- Step 4: „Utwórz pytanie” opens the question bank the spec created ---
    const createQuestion = page.getByRole('link', { name: COPY.createQuestion });
    await expect(createQuestion, 'the quick action is a link').toHaveAttribute(
      'href',
      '/edu/questions',
    );
    await createQuestion.click();
    await expect(page).toHaveURL(/\/edu\/questions$/, { timeout: 20_000 });
    await expect(
      page.getByText(BANK_NAME, { exact: true }).filter({ visible: true }).first(),
      'the question bank created through the API is listed',
    ).toBeVisible();

    // --- Step 4: „Utwórz fiszkę” opens the deck the spec created ---
    await page.goto('/edu');
    const createFlashcard = page.getByRole('link', { name: COPY.createFlashcard });
    await expect(createFlashcard, 'the quick action is a link').toHaveAttribute(
      'href',
      '/edu/flashcards',
    );
    await createFlashcard.click();
    await expect(page).toHaveURL(/\/edu\/flashcards$/, { timeout: 20_000 });
    await expect(
      page.getByText(DECK_NAME, { exact: true }).filter({ visible: true }).first(),
      'the deck created through the API is listed',
    ).toBeVisible();
    await expect(
      page.getByText(`${CARD_COUNT} fiszki`, { exact: true }).filter({ visible: true }).first(),
      'the deck carries the cards the spec created',
    ).toBeVisible();

    await expect(page.getByText(COPY.notFound, { exact: true })).toHaveCount(0);
    expect(pageErrors, 'uncaught page errors during the dashboard walk').toEqual([]);
  });
});
