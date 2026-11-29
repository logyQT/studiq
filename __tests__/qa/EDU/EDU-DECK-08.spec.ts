import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';

/**
 * EDU-DECK-08 — an empty card list says its true reason: a filter, no cards, or a
 * failed request.
 *
 * Case: `qa/cases/EDU-DECK-08.md`. A teacher deck with one card shows the empty-deck
 * copy („Nic tutaj jeszcze nie ma, stwórz swoją pierwszą fiszkę!”) when the search
 * hides the card, while the header badge still says „1 fiszka”. The deck view must
 * name the search or the filters and offer „Wyczyść filtry”; a deck that really has
 * no cards keeps the collection copy and „Utwórz Swoją Pierwszą Fiszkę”. A card
 * request that fails draws „Nie udało się wczytać listy” and „Spróbuj ponownie”
 * instead of either empty-state copy (#1592), and the retry loads the cards.
 *
 * Tenant: the `content` profile (org, manager, teacher, student, group `G1`),
 * seeded once before Playwright starts:
 *   `bun run env:run -- bun scripts/qa-tenant.ts EDU-DECK-08 --fresh`.
 * The spec creates its own personal decks and the topic through the product API.
 *
 * Walk (2026-11-29, `fix/deck-view-error-state`, production build at :3000): a personal deck with
 * one card shows „1 fiszka”; `zz` in „Szukaj fiszek...” draws „Nie znaleziono
 * fiszek dla „zz”” and „Wyczyść filtry” instead of the empty-deck copy; the reset
 * brings the card back and clears the topic filter; a topic with no card draws „Nie
 * znaleziono fiszek dla wybranych filtrów”; a deck with no cards keeps „Nic tutaj
 * jeszcze nie ma, stwórz swoją pierwszą fiszkę!” and „Utwórz Swoją Pierwszą Fiszkę”.
 * The same holds for `/app` (student) in both locales. Blocking
 * `GET /api/v1/flashcards?*` draws „Nie udało się wczytać listy” with „Spróbuj
 * ponownie” after the query's two retries, with no empty-deck copy, no „Utwórz
 * Swoją Pierwszą Fiszkę” and no „Wyczyść filtry”; unblocking and pressing the retry
 * loads the card. The blocked request with `zz` active keeps the error copy and
 * never shows „Nie znaleziono fiszek dla „zz””; the retry then shows it (a 200 with
 * no match), and „Wyczyść filtry” brings the card back. In `en` the blocked request
 * reads „The list could not be loaded” / „Try again”.
 *
 * Mutation (proves this spec can fail): in `deck-detail-screen.tsx`, drop the
 * `isError` / `onRetry` props from the `PageGrid` call and the two hook fields they
 * read, rebuild, run this spec → three tests fail on their first assertion: „a
 * failed card request says the list failed” finds no „Nie udało się wczytać listy”
 * and the snapshot shows the empty-deck heading „Nic tutaj jeszcze nie ma, stwórz
 * swoją pierwszą fiszkę!”; „a failed search says the request failed” shows „Nie
 * znaleziono fiszek dla „zz””. Result: KILLED; the restored build passes 4/4 twice.
 */

const CASE = 'EDU-DECK-08';

/** Names carry the tenant run suffix so a retry never reuses an earlier attempt. */
function deckName(tenant: QaTenant, label: string): string {
  return `EDU-DECK-08 ${label} ${tenant.runSuffix ?? 'base'}`;
}

function topicName(tenant: QaTenant): string {
  return `EDU-DECK-08 temat ${tenant.runSuffix ?? 'base'}`;
}

/** Polish copy the case quotes, as rendered by the current product. */
const COPY = {
  badge: '1 fiszka',
  empty: 'Nic tutaj jeszcze nie ma, stwórz swoją pierwszą fiszkę!',
  createFirst: 'Utwórz Swoją Pierwszą Fiszkę',
  searchPlaceholder: 'Szukaj fiszek...',
  query: 'zz',
  noResultsQuery: 'Nie znaleziono fiszek dla „zz”',
  noResultsFilters: 'Nie znaleziono fiszek dla wybranych filtrów',
  clearFilters: 'Wyczyść filtry',
  allTopics: 'Wszystkie tematy',
  loadError: 'Nie udało się wczytać listy',
  retry: 'Spróbuj ponownie',
} as const;

/** The English render of the same states, for the second-locale pass. */
const EN = {
  empty: 'Nothing here yet, create your first flashcard!',
  loadError: 'The list could not be loaded',
  retry: 'Try again',
} as const;

/**
 * The deck's card list: `GET /api/v1/flashcards?deckIds=…`. The deck header reads
 * `/api/v1/flashcards/decks/…`, which this pattern leaves alone.
 */
const CARD_LIST = /\/api\/v1\/flashcards\?/;

const CARD = { front: 'Pytanie pierwsze', back: 'Odpowiedź pierwsza' } as const;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface DeckRow {
  id: string;
  name: string;
  flashcard_count: number;
}

interface FlashcardRow {
  id: string;
}

interface TopicRow {
  id: string;
  name: string;
}

/** `GET` an endpoint as the signed-in user and unwrap the response envelope. */
async function getData<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok(), `GET ${url} → ${response.status()} ${await response.text()}`).toBe(true);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `GET ${url} success flag`).toBe(true);
  return body.data;
}

/** A retry against the same tenant starts from the same state. */
async function resetDecks(page: Page, tenant: QaTenant): Promise<void> {
  for (const label of ['one card', 'empty']) {
    const name = deckName(tenant, label);
    const { items } = await getData<{ items: DeckRow[] }>(
      page,
      '/api/v1/flashcards/decks?limit=100',
    );
    for (const deck of items.filter((row) => row.name === name)) {
      const response = await page.request.delete(`/api/v1/flashcards/decks/${deck.id}`);
      expect(
        response.ok(),
        `DELETE /api/v1/flashcards/decks/${deck.id} → ${response.status()}`,
      ).toBe(true);
    }
  }
}

async function createDeck(page: Page, name: string): Promise<DeckRow> {
  const response = await page.request.post('/api/v1/flashcards/decks', {
    data: { name, visibility: 'personal' },
  });
  expect(
    response.status(),
    `POST /api/v1/flashcards/decks → ${response.status()} ${await response.text()}`,
  ).toBe(201);
  return (await json<ApiEnvelope<DeckRow>>(response)).data;
}

async function createCard(page: Page, deckId: string): Promise<FlashcardRow> {
  const response = await page.request.post('/api/v1/flashcards', {
    data: { deckId, ...CARD },
  });
  expect(
    response.status(),
    `POST /api/v1/flashcards → ${response.status()} ${await response.text()}`,
  ).toBe(201);
  return (await json<ApiEnvelope<FlashcardRow>>(response)).data;
}

/** The tenant's topic, created once per attempt (a retry reuses its own). */
async function ensureTopic(page: Page, name: string): Promise<TopicRow> {
  const { items } = await getData<{ items: TopicRow[] }>(page, '/api/v1/topics?limit=100');
  const existing = items.find((row) => row.name === name);
  if (existing) return existing;

  const response = await page.request.post('/api/v1/topics', { data: { name } });
  expect(
    response.status(),
    `POST /api/v1/topics → ${response.status()} ${await response.text()}`,
  ).toBe(201);
  return (await json<ApiEnvelope<TopicRow>>(response)).data;
}

/** The topic filter's trigger (the other `select` on the screen is the sort order). */
function topicFilter(page: Page) {
  return page.locator('[data-slot="select-trigger"]').filter({ hasText: COPY.allTopics });
}

/** Assert the deck view offers no way to create the first card. */
async function expectCollectionCopyAbsent(page: Page): Promise<void> {
  await expect(
    page.getByText(COPY.empty, { exact: true }),
    'a filtered deck must not claim it has no cards',
  ).toHaveCount(0);
  await expect(page.getByRole('button', { name: COPY.createFirst })).toHaveCount(0);
}

test.describe('@case:EDU-DECK-08 @area:EDU @prio:P2 deck view names the true reason a card list is empty', () => {
  test('a search or topic filter that hides every card offers a reset, an empty deck keeps the create copy', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, tenant, 'teacher', { locale: 'pl' });
    expect(new URL(page.url()).pathname, 'the educator lands on /edu').toBe('/edu');

    await resetDecks(page, tenant);

    const deck = await createDeck(page, deckName(tenant, 'one card'));
    const card = await createCard(page, deck.id);
    const emptyDeck = await createDeck(page, deckName(tenant, 'empty'));
    const topic = await ensureTopic(page, topicName(tenant));

    await page.goto(`/edu/flashcards/${deck.id}`);
    await expect(page).toHaveURL(new RegExp(`/edu/flashcards/${deck.id}$`));
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    await expect(page.getByText(COPY.badge, { exact: true })).toBeVisible();
    await expect(page.locator(`#fc-${card.id}`)).toBeVisible();
    await expect(page.getByText(COPY.empty, { exact: true })).toHaveCount(0);

    // ── A search that matches nothing names the query ───────────────────────
    const search = page.getByPlaceholder(COPY.searchPlaceholder);
    await search.fill(COPY.query);
    await expect(
      page.getByText(COPY.noResultsQuery, { exact: true }),
      'the list names the search that hid the card',
    ).toBeVisible();
    await expectCollectionCopyAbsent(page);
    await expect(page.getByRole('button', { name: COPY.clearFilters })).toBeVisible();

    // The list is filtered, not empty: the deck still holds its card.
    const { items: hidden } = await getData<{ items: FlashcardRow[] }>(
      page,
      `/api/v1/flashcards?deckIds=${deck.id}&q=${COPY.query}&limit=100`,
    );
    expect(hidden, 'the search matches no card in this deck').toEqual([]);
    const { items: stored } = await getData<{ items: FlashcardRow[] }>(
      page,
      `/api/v1/flashcards?deckIds=${deck.id}&limit=100`,
    );
    expect(
      stored.map((row) => row.id),
      'the deck still stores its card',
    ).toEqual([card.id]);
    await expect(page.getByText(COPY.badge, { exact: true })).toBeVisible();

    // ── The reset restores the card ─────────────────────────────────────────
    await page.getByRole('button', { name: COPY.clearFilters }).click();
    await expect(page.locator(`#fc-${card.id}`)).toBeVisible();
    await expect(page.getByText(COPY.noResultsQuery, { exact: true })).toHaveCount(0);
    await expect(search).toHaveValue('');

    // ── A topic filter that matches nothing names the filters ───────────────
    await topicFilter(page).click();
    await page.getByRole('option', { name: topic.name, exact: true }).click();
    await expect(
      page.getByText(COPY.noResultsFilters, { exact: true }),
      'the list names the filters that hid the card',
    ).toBeVisible();
    await expectCollectionCopyAbsent(page);

    await page.getByRole('button', { name: COPY.clearFilters }).click();
    await expect(page.locator(`#fc-${card.id}`)).toBeVisible();
    await expect(topicFilter(page), 'the reset also clears the topic filter').toContainText(
      COPY.allTopics,
    );

    // ── A deck with no cards keeps the collection copy ──────────────────────
    await page.goto(`/edu/flashcards/${emptyDeck.id}`);
    await expect(page.getByText(COPY.empty, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: COPY.createFirst })).toBeVisible();
    await expect(
      page.getByRole('button', { name: COPY.clearFilters }),
      'there is no filter to reset in an empty deck',
    ).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });

  test('a failed card request says the list failed and the retry loads the cards', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, tenant, 'teacher', { locale: 'pl' });
    await resetDecks(page, tenant);
    const deck = await createDeck(page, deckName(tenant, 'one card'));
    const card = await createCard(page, deck.id);

    await page.route(CARD_LIST, (route) => route.abort());
    await page.goto(`/edu/flashcards/${deck.id}`);

    // The query retries an aborted request twice (1 s + 2 s backoff) before it
    // reports the failure, so the error state lands past the shared 4 s budget.
    await expect(
      page.getByText(COPY.loadError, { exact: true }),
      'a failed card request says the list failed',
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: COPY.retry })).toBeVisible();
    await expectCollectionCopyAbsent(page);
    await expect(
      page.getByRole('button', { name: COPY.clearFilters }),
      'a failed request is not a filter that hid the cards',
    ).toHaveCount(0);
    await expect(page.locator(`#fc-${card.id}`)).toHaveCount(0);

    await page.unroute(CARD_LIST);
    await page.getByRole('button', { name: COPY.retry }).click();
    await expect(
      page.locator(`#fc-${card.id}`),
      'the retry issues the card request again and the card arrives',
    ).toBeVisible();
    await expect(page.getByText(COPY.loadError, { exact: true })).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });

  test('a failed card request with a search active names the failure, not the search', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    await loginAs(page, tenant, 'teacher', { locale: 'pl' });
    await resetDecks(page, tenant);
    const deck = await createDeck(page, deckName(tenant, 'one card'));
    const card = await createCard(page, deck.id);

    await page.goto(`/edu/flashcards/${deck.id}`);
    await expect(page.locator(`#fc-${card.id}`)).toBeVisible();

    // A 4xx is terminal for the query, so the searched failure lands without the
    // abort path's backoff and the assertion reads one settled state.
    await page.route(CARD_LIST, (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'UNPROCESSABLE_ENTITY' }),
      }),
    );
    await page.getByPlaceholder(COPY.searchPlaceholder).fill(COPY.query);

    await expect(
      page.getByText(COPY.loadError, { exact: true }),
      'a failed search says the request failed',
    ).toBeVisible();
    await expect(
      page.getByText(COPY.noResultsQuery, { exact: true }),
      'a failed request never claims the search matched nothing',
    ).toHaveCount(0);
    await expectCollectionCopyAbsent(page);

    await page.unroute(CARD_LIST);
    await page.getByRole('button', { name: COPY.retry }).click();
    // Only a successful request replaces the failure with the search's own answer.
    await expect(page.getByText(COPY.noResultsQuery, { exact: true })).toBeVisible();
    await expect(page.getByText(COPY.loadError, { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: COPY.clearFilters }).click();
    await expect(page.locator(`#fc-${card.id}`)).toBeVisible();
  });

  test('the English locale names the failure in English and the retry loads the cards', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    await loginAs(page, tenant, 'teacher', { locale: 'en' });
    await resetDecks(page, tenant);
    const deck = await createDeck(page, deckName(tenant, 'one card'));
    const card = await createCard(page, deck.id);

    await page.route(CARD_LIST, (route) => route.abort());
    await page.goto(`/edu/flashcards/${deck.id}`);

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    // Same twice-retried abort as the Polish test above.
    await expect(
      page.getByText(EN.loadError, { exact: true }),
      'the failure is translated, not the Polish string',
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: EN.retry })).toBeVisible();
    await expect(
      page.getByText(EN.empty, { exact: true }),
      'a failed request must not claim the deck is empty',
    ).toHaveCount(0);
    await expect(page.getByText(COPY.loadError, { exact: true })).toHaveCount(0);

    await page.unroute(CARD_LIST);
    await page.getByRole('button', { name: EN.retry }).click();
    await expect(page.locator(`#fc-${card.id}`), 'the retry loads the cards').toBeVisible();
    await expect(page.getByText(EN.loadError, { exact: true })).toHaveCount(0);
  });
});
