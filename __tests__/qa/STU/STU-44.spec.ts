import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createQaSupabase } from '#test/helpers/db-admin';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, tenantUser, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * STU-44 — Statystyki, zakładka „Aktywność” (`/app/stats/activity`).
 *
 * Case: open `/app/stats/activity`, then switch the chart range 7 dni / 30 dni /
 * 1 rok. Expected: the „Aktywność dzienna” chart, the counters „Powtórki w tym
 * tygodniu”, „Poprawne”, „Do powtórki dziś” and „Dzienny cel”; the range switch
 * recalculates the chart without errors; today's reviews match the sessions
 * actually performed.
 *
 * Prerequisite (the case's „Konto po nauce w ostatnich dniach”, reconciled with
 * the tenant seeder): a signed-in student with a study history. The legacy manual
 * accounts (`student1@…`, password `pass`) are never used; the case runs on its
 * own `content` tenant, seeded by the suite runner before every independent run:
 *
 *   bun scripts/qa-tenant.ts STU-44 --fresh
 *
 * There is no profile file: the default `content` shape gives the org
 * `qa-stu-44-<suffix>` with a manager, an educator and the student this case logs
 * in as, plus the default group `G1` — every id derived from `tenantId(...)`.
 *
 * The spec builds its own study history, so every number on the page is the
 * fixture's:
 *
 * 1. A `STU-44 <run>` deck with three cards and six reviews, written through the
 *    product API with one `sessionId` (`POST /api/v1/flashcards/batch/practice`,
 *    the endpoint a study session uses). The trigger rolls those six into today's
 *    `user_daily_activity` row — the only path the product offers, and it only
 *    ever writes *today*.
 * 2. An account with history over the *last days* needs past dates, and no
 *    product endpoint can write them. Those three rows (3, 20 and 40 days back)
 *    are inserted for this tenant's own student through the suite's service-role
 *    client, which also makes the three ranges distinguishable (see the range
 *    assertions). Today's rollup row is never written here.
 * 3. `PUT /api/v1/flashcards/practice/settings` sets the daily goal to 30 — above
 *    the busiest day, so the chart's goal line is only visible when
 *    `ifOverflow="extendDomain"` keeps it in the y-domain (#918).
 *
 * No global row is read or written: no seed content, admin setting, feature flag,
 * plan or platform singleton. Deleting the run's own deck cascades its cards,
 * practice rows and review states, so a repeat pass on the same tenant starts
 * clean — but the daily rollup row survives a deck delete, which is why the
 * today assertion is a delta from a baseline read rather than an absolute count.
 *
 * Walk (2026-11-28, `test/qa-STU-44` @ `0a68ba9c`, Polish UI, production build on
 * `:3001`):
 * 1. The page is headed „Aktywność” and shows six counters in one row: the case's
 *    four plus „Powtórka” and „Oporne”. Their values are exactly the API's.
 * 2. „Aktywność dzienna” carries the 7 dni / 30 dni / 1 rok buttons; the sibling
 *    „Czas nauki” card has its own „Ostatnie N dni” selector (a different one).
 * 3. At goal 30 with a daily maximum of 8 the chart renders the dashed goal line
 *    (`.recharts-reference-line`) and the „Dzienny cel” label inside the plot. At
 *    goal 0 the line and the label are both gone and the counter reads just the
 *    review count — the shipped `/goal` format only appears while a goal is set.
 * 4. Each range switch re-queries `/api/v1/stats/activity?range=…` and redraws the
 *    x-axis: 2 days for 7 dni, 3 for 30 dni, 4 for 1 rok. Returning to 7 dni
 *    re-renders from the cache (no second request). No console or page errors.
 *
 * Mutation (proves this spec can fail), both run on the production build:
 * 1. `overview-tab.tsx` lost the „Dzienny cel” computation (`value={activityLoading ?
 *    '...' : 0}`) → `Expected: "6 / 30"` / `Received: "0"` on the counter
 *    assertion.
 * 2. `daily-activity-chart.tsx` lost `ifOverflow="extendDomain"` → at goal 30 the
 *    dashed line is discarded, so the goal-line assertion reports `Expected: 1` /
 *    `Received: 0` for `.recharts-reference-line`.
 */

const CASE = 'STU-44';
const DECKS_URL = '/api/v1/flashcards/decks';
const PRACTICE_URL = '/api/v1/flashcards/batch/practice';
const ACTIVITY_URL = '/api/v1/stats/activity';
const STATES_URL = '/api/v1/flashcards/practice/states';
const SETTINGS_URL = '/api/v1/flashcards/practice/settings';

const GOAL = 30;

/** The case's copy, as the shipped Polish UI renders it. */
const UI = {
  heading: 'Aktywność',
  chart: 'Aktywność dzienna',
  counters: {
    week: 'Powtórki w tym tygodniu',
    correct: 'Poprawne',
    dueToday: 'Do powtórki dziś',
    dailyGoal: 'Dzienny cel',
  },
  ranges: { '7d': '7 dni', '30d': '30 dni', '1y': '1 rok' },
} as const;

/** Three cards, six reviews, four correct — the run's whole study history. */
const PRACTICES: readonly (readonly boolean[])[] = [
  [true, false],
  [true, true],
  [false, true],
];
const REVIEWS_PERFORMED = PRACTICES.reduce((sum, card) => sum + card.length, 0);
const CORRECT_PERFORMED = PRACTICES.reduce(
  (sum, card) => sum + card.filter((wasCorrect) => wasCorrect).length,
  0,
);

/**
 * Past days this tenant's student studied, written because the product can only
 * record today. `daysAgo` 3 also lands in the fixed last-7-days window behind
 * „Powtórki w tym tygodniu”; 20 is only inside `range=30d`, 40 only inside `1y`.
 */
const HISTORY = [
  { daysAgo: 3, reviews: 4, correct: 3 },
  { daysAgo: 20, reviews: 2, correct: 2 },
  { daysAgo: 40, reviews: 5, correct: 0 },
] as const;

/** Rows per range: today + 3 days back in all three, 20 back in 30 dni, 40 back in 1 rok. */
const RANGE_ROWS = { '7d': 2, '30d': 3, '1y': 4 } as const;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface DailyActivityItem {
  date: string;
  reviews_count: number;
  reviews_correct: number;
}

interface Activity {
  items: DailyActivityItem[];
  dailyReviewGoal: number;
}

interface StateBreakdown {
  learning: number;
}

interface Deck {
  id: string;
  name: string;
}

type QaDb = ReturnType<typeof createQaSupabase>;

/** The UTC `YYYY-MM-DD` the activity rows, the weekly window and the app share. */
function dayKey(daysAgo = 0): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

/** A counter's value: `StatCard` renders the title `<p>` and its value `<p>`. */
function counterValue(page: Page, title: string): Locator {
  return page
    .locator('p')
    .filter({ hasText: new RegExp(`^${title}$`) })
    .locator('xpath=following-sibling::p[1]');
}

/** The „Aktywność dzienna” card — the chart's range buttons and plot live inside it. */
function activityChart(page: Page): Locator {
  return page.locator('[data-slot="card"]').filter({ hasText: UI.chart });
}

/** The chart's x-axis labels: `MM-DD`, one per activity row it was given. */
function chartDays(page: Page): Locator {
  return activityChart(page).locator(
    '.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value',
  );
}

async function getActivity(page: Page, range: keyof typeof RANGE_ROWS): Promise<Activity> {
  const response = await page.request.get(`${ACTIVITY_URL}?range=${range}`);
  expect(response.status(), `GET ${ACTIVITY_URL}?range=${range}`).toBe(200);
  return (await json<ApiEnvelope<Activity>>(response)).data;
}

/** Sums the last-7-days rows — the fixed window behind „Powtórki w tym tygodniu” and „Poprawne”. */
function sumWeek(items: DailyActivityItem[]): { reviews: number; correct: number } {
  const start = dayKey(7);
  const week = items.filter((item) => item.date >= start);
  return {
    reviews: week.reduce((sum, item) => sum + item.reviews_count, 0),
    correct: week.reduce((sum, item) => sum + item.reviews_correct, 0),
  };
}

/** Today's rolled-up reviews — the number the „Dzienny cel” card compares to the goal. */
function sumToday(items: DailyActivityItem[]): number {
  return items
    .filter((item) => item.date === dayKey())
    .reduce((sum, item) => sum + item.reviews_count, 0);
}

/** Drop this case's own decks; the schema cascades their cards and practice rows. */
async function clearRunDecks(page: Page): Promise<void> {
  const listResponse = await page.request.get(`${DECKS_URL}?limit=100`);
  expect(listResponse.status(), `GET ${DECKS_URL}`).toBe(200);
  const list = await json<ApiEnvelope<{ items: Deck[] }>>(listResponse);
  for (const deck of list.data.items.filter((item) => item.name.startsWith(`${CASE} `))) {
    const deleted = await page.request.delete(`${DECKS_URL}/${deck.id}`);
    expect(deleted.status(), `DELETE ${DECKS_URL}/${deck.id} (${deck.name})`).toBe(200);
  }
}

/**
 * Give this tenant's own student the case's „study in recent days” history. The
 * daily rollup is written by a `flashcard_practice` trigger that always uses
 * today's date, so past days have no product path; every row here is keyed to the
 * seeded student and `daysAgo` is never 0, so today's rollup stays the run's.
 */
async function seedHistory(db: QaDb, userId: string): Promise<void> {
  const { error } = await db.from('user_daily_activity').upsert(
    HISTORY.map((day) => ({
      user_id: userId,
      date: dayKey(day.daysAgo),
      reviews_count: day.reviews,
      reviews_correct: day.correct,
    })),
    { onConflict: 'user_id,date' },
  );
  if (error) throw new Error(`${CASE}: could not seed the daily rollup: ${error.message}`);
}

/** Create the run's deck and cards, then the six reviews under one session id. */
async function studyTheDeck(page: Page, run: string): Promise<void> {
  const deckResponse = await page.request.post(DECKS_URL, { data: { name: `${CASE} ${run}` } });
  expect(deckResponse.status(), `create deck ${CASE} ${run}`).toBe(201);
  const deckId = (await json<ApiEnvelope<{ id: string }>>(deckResponse)).data.id;

  const cardIds: string[] = [];
  for (const [index] of PRACTICES.entries()) {
    const created = await page.request.post('/api/v1/flashcards', {
      data: {
        deckId,
        front: `Fiszka ${index + 1} ${run}`,
        back: `Odpowiedz ${index + 1} ${run}`,
      },
    });
    expect(created.status(), `create card ${index + 1}`).toBe(201);
    cardIds.push((await json<ApiEnvelope<{ id: string }>>(created)).data.id);
  }

  const sessionId = randomUUID();
  const practiced = await page.request.post(PRACTICE_URL, {
    data: {
      mode: 'review',
      items: PRACTICES.flatMap((card, index) =>
        card.map((wasCorrect) => ({
          flashcardId: cardIds[index],
          wasCorrect,
          sessionId,
        })),
      ),
    },
  });
  expect(practiced.status(), `practice ${REVIEWS_PERFORMED} reviews`).toBe(200);
}

/**
 * Click a range button and wait for the activity request it fires. The wait is
 * longer than the shared 4 s because it spans a click, a fetch and a Recharts
 * recompute of the whole plot, and a miss costs the whole test.
 */
async function switchRange(
  page: Page,
  range: keyof typeof RANGE_ROWS,
): Promise<DailyActivityItem[]> {
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      response.url().includes(`${ACTIVITY_URL}?range=${range}`),
    { timeout: 15_000 },
  );
  await activityChart(page).getByRole('button', { name: UI.ranges[range], exact: true }).click();
  const response = await responsePromise;
  expect(response.status(), `GET ${ACTIVITY_URL}?range=${range}`).toBe(200);
  return (await json<ApiEnvelope<Activity>>(response)).data.items;
}

test.describe('@case:STU-44 @area:STU @prio:P2 stats activity tab', () => {
  test('reports the activity counters, the daily goal and a chart that recalculates per range', async ({
    page,
  }) => {
    const tenant: QaTenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content profile`).toBe('content');
    const run = tenant.runSuffix ?? tenant.key.slice(-6);
    const student = tenantUser(tenant, 'student');
    const db = createQaSupabase();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, tenant, 'student', { locale: 'pl', waitFor: /\/app(\/|$)/ });

    // ── Precondition: the student's own study history, and a goal of 30 ───────
    await clearRunDecks(page);
    await seedHistory(db, student.id);

    const settings = await page.request.put(SETTINGS_URL, { data: { dailyReviewGoal: GOAL } });
    expect(settings.status(), `PUT ${SETTINGS_URL}`).toBe(200);
    // A repeat pass on the same tenant has already reviewed today, and the daily
    // rollup row survives the deck delete, so both counters are asserted as deltas
    // from a baseline read: only the six reviews this run performs may move them.
    const before = await getActivity(page, '7d');
    const todayBefore = sumToday(before.items);
    const weekBefore = sumWeek(before.items);

    await studyTheDeck(page, run);

    const week = await getActivity(page, '7d');
    expect(week.dailyReviewGoal, `${ACTIVITY_URL} reports the goal this run set`).toBe(GOAL);
    const statesResponse = await page.request.get(STATES_URL);
    expect(statesResponse.status(), `GET ${STATES_URL}`).toBe(200);
    const states = (await json<ApiEnvelope<StateBreakdown>>(statesResponse)).data;

    const todayReviews = sumToday(week.items);
    expect(
      todayReviews - todayBefore,
      `today's rolled-up reviews for the ${REVIEWS_PERFORMED} reviews this run performed`,
    ).toBe(REVIEWS_PERFORMED);

    const weekly = sumWeek(week.items);
    expect(
      weekly.reviews - weekBefore.reviews,
      `the last-7-days rows of ${ACTIVITY_URL} for the reviews this run performed`,
    ).toBe(REVIEWS_PERFORMED);
    expect(
      weekly.correct - weekBefore.correct,
      `the last-7-days correct rows of ${ACTIVITY_URL} for the correct reviews this run performed`,
    ).toBe(CORRECT_PERFORMED);

    // ── Step 1: /app/stats/activity ──────────────────────────────────────────
    await page.goto('/app/stats/activity');
    await expect(page.getByRole('heading', { level: 1, name: UI.heading })).toBeVisible();

    await expect(counterValue(page, UI.counters.week)).toHaveText(String(weekly.reviews));
    await expect(counterValue(page, UI.counters.correct)).toHaveText(String(weekly.correct));
    await expect(counterValue(page, UI.counters.dueToday)).toHaveText(String(states.learning));
    await expect(counterValue(page, UI.counters.dailyGoal)).toHaveText(`${todayReviews} / ${GOAL}`);

    // ── Step 1b: the goal line sits above the busiest day ────────────────────
    const chart = activityChart(page);
    await expect(chart, 'the „Aktywność dzienna” card').toHaveCount(1);
    await expect(chart.locator('.recharts-bar-rectangle').first()).toBeVisible();
    await expect(
      chart.locator('.recharts-reference-line'),
      `the dashed goal line at a goal of ${GOAL}, above the tallest bar`,
    ).toHaveCount(1);
    await expect(chart.locator('svg .recharts-label')).toHaveText(UI.counters.dailyGoal);

    // ── Step 2: 7 dni → 30 dni → 1 rok recalculates the chart ───────────────
    const thirtyDays = await switchRange(page, '30d');
    await expect(chartDays(page)).toHaveText(thirtyDays.map((item) => item.date.slice(5)));
    expect(thirtyDays.length, '30 dni covers the day 20 days back').toBe(RANGE_ROWS['30d']);

    const year = await switchRange(page, '1y');
    await expect(chartDays(page)).toHaveText(year.map((item) => item.date.slice(5)));
    expect(year.length, '1 rok covers the day 40 days back').toBe(RANGE_ROWS['1y']);
    // The two weekly cards promise a fixed 7-day window whatever range is shown (#383),
    // and this payload holds more than that window, so a card following the chart differs.
    expect(
      year.reduce((sum, item) => sum + item.reviews_count, 0),
      'the 1 rok payload is larger than the weekly window',
    ).toBeGreaterThan(weekly.reviews);
    await expect(counterValue(page, UI.counters.week)).toHaveText(String(weekly.reviews));
    await expect(counterValue(page, UI.counters.correct)).toHaveText(String(weekly.correct));

    // The 7-day payload is still cached, so this range redraws without a request.
    await chart.getByRole('button', { name: UI.ranges['7d'], exact: true }).click();
    const sevenDays = await getActivity(page, '7d');
    await expect(chartDays(page)).toHaveText(sevenDays.items.map((item) => item.date.slice(5)));
    expect(sevenDays.items.length, '7 dni covers today and the day 3 days back').toBe(
      RANGE_ROWS['7d'],
    );

    // ── Step 3: no goal, no goal line ────────────────────────────────────────
    const cleared = await page.request.put(SETTINGS_URL, { data: { dailyReviewGoal: 0 } });
    expect(cleared.status(), `PUT ${SETTINGS_URL} with a goal of 0`).toBe(200);
    const goalOff = await getActivity(page, '7d');
    expect(goalOff.dailyReviewGoal, 'the goal is off').toBe(0);

    await page.reload();
    await expect(counterValue(page, UI.counters.dailyGoal), 'today only, no „/ goal”').toHaveText(
      String(sumToday(goalOff.items)),
    );
    await expect(chart, 'the „Aktywność dzienna” card').toHaveCount(1);
    await expect(chart.locator('.recharts-reference-line')).toHaveCount(0);
    await expect(chart.locator('svg .recharts-label')).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
    expect(consoleErrors, 'console errors').toEqual([]);
  });
});
