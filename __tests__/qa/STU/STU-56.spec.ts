import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { createQaSupabase } from '#test/helpers/db-admin';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * STU-56 — the dashboard `dueToday` equals the practice due count for the same
 * caller and scope (#1815). Three cards are due in the review-state table but
 * hidden from the practice queue: one suspended card, one card in a suspended
 * deck, and one resting leech. The dashboard used to count all four; it must
 * count the one the queue would serve.
 *
 * Case: `qa/cases/STU-56.md`.
 *
 * Tenant (deterministic `content` profile, one fresh run suffix per independent
 * run):
 *
 *   bun scripts/qa-tenant.ts STU-56 --fresh
 *
 * The spec logs the tenant's student in **without** an active org (personal
 * scope) and builds four decks with one card each through the product API. The
 * only service-role writes are the documented "time" exception
 * (`__tests__/helpers/db-admin.ts`): the four review states this spec just
 * created are aged into the past, and one of them gets an active leech rest
 * because the product has no "rest now" action. Every row is keyed by an id this
 * spec created.
 *
 * Acceptance points:
 * 1. `GET /api/v1/flashcards/practice/due/count` → `count` 1.
 * 2. `GET /api/v1/stats/student` → `dueToday` 1, equal to the practice count.
 * 3. `/app` (pl) reads „Masz 1 fiszkę do powtórki dzisiaj.” and (en) „You have 1
 *    card due for review today.”.
 */

const CASE = 'STU-56';

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

async function postData<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.post(url, { data });
  expect(response.status(), `POST ${url}`).toBe(201);
  return (await json<ApiEnvelope<T>>(response)).data;
}

/** One deck and one card through the product API, practised once. */
async function seedDueCard(page: Page, label: string): Promise<{ deckId: string; cardId: string }> {
  const deck = await postData<{ id: string }>(page, '/api/v1/flashcards/decks', {
    name: `STU-56 ${label}`,
  });
  const card = await postData<{ id: string }>(page, '/api/v1/flashcards', {
    deckId: deck.id,
    front: `STU-56 ${label} front`,
    back: `STU-56 ${label} back`,
  });
  await postData(page, `/api/v1/flashcards/${card.id}/practice`, {
    wasCorrect: true,
    confidenceLevel: 4,
  });
  return { deckId: deck.id, cardId: card.id };
}

test.describe('@case:STU-56 @area:STU @prio:P2 dashboard due count matches the practice queue', () => {
  test('a suspended card, a suspended deck and a resting leech do not inflate dueToday', async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const tenant: QaTenant = loadTenant(CASE);
    // Personal scope: the counts under test answer for the caller's own cards.
    await loginAs(page, tenant, 'student', {
      locale: 'pl',
      activeOrgId: null,
      waitFor: /\/app$/,
    });

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    const plain = await seedDueCard(page, 'plain');
    const suspended = await seedDueCard(page, 'suspended-card');
    const resting = await seedDueCard(page, 'leech-rest');
    const deckSuspended = await seedDueCard(page, 'suspended-deck');

    // The documented "time" exception: age only this spec's four review states.
    const db = createQaSupabase();
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const aged = await db
      .from('flashcard_review_state')
      .update({ next_review_at: past })
      .in('flashcard_id', [plain.cardId, suspended.cardId, resting.cardId, deckSuspended.cardId])
      .select('flashcard_id');
    expect(aged.error, 'backdate the review states this spec just created').toBeNull();
    expect(aged.data, 'only the four cards created by this spec were aged').toHaveLength(4);

    const rested = await db
      .from('flashcard_review_state')
      .update({
        is_leech: true,
        leech_stage: 1,
        leech_rest_until: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      })
      .eq('flashcard_id', resting.cardId);
    expect(rested.error, 'put the third card into an active leech rest').toBeNull();

    // The two product suspensions, through their own actions.
    const cardSuspension = await page.request.put(`/api/v1/flashcards/${suspended.cardId}`, {
      data: { suspended: true },
    });
    expect(cardSuspension.status(), 'suspend the second card').toBe(200);
    const deckSuspension = await page.request.put(
      `/api/v1/flashcards/decks/${deckSuspended.deckId}`,
      {
        data: { suspended: true },
      },
    );
    expect(deckSuspension.status(), 'suspend the fourth deck').toBe(200);

    // --- Steps 4: the two reads answer the same count ---------------------
    const practiceResponse = await page.request.get('/api/v1/flashcards/practice/due/count');
    expect(practiceResponse.status(), 'GET /api/v1/flashcards/practice/due/count').toBe(200);
    const practice = (await json<ApiEnvelope<{ count: number }>>(practiceResponse)).data;

    const statsResponse = await page.request.get('/api/v1/stats/student');
    expect(statsResponse.status(), 'GET /api/v1/stats/student').toBe(200);
    const stats = (await json<ApiEnvelope<{ dueToday: number }>>(statsResponse)).data;

    expect(practice.count, 'practice queue: only the plain due card').toBe(1);
    expect(stats.dueToday, 'dashboard dueToday: only the plain due card').toBe(1);
    expect(stats.dueToday, 'the dashboard matches the practice queue').toBe(practice.count);

    await page.reload();
    await expect(page.getByText('Masz 1 fiszkę do powtórki dzisiaj.')).toBeVisible();
    await expect(page.getByText('Masz 2 fiszki do powtórki dzisiaj.')).toHaveCount(0);

    // --- Step 5: the English copy carries the same number ------------------
    const { hostname } = new URL(page.url());
    await page
      .context()
      .addCookies([{ name: 'NEXT_LOCALE', value: 'en', domain: hostname, path: '/' }]);
    await page.reload();
    await expect(page.getByText('You have 1 card due for review today.')).toBeVisible();

    const body = await page.locator('body').innerText();
    expect(body, 'the dashboard must not print NaN/undefined').not.toMatch(/\b(?:NaN|undefined)\b/);
    expect(pageErrors, 'no browser console errors during the walk').toEqual([]);
  });
});
