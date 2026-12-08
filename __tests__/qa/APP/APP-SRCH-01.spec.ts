import type { Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { expect, loadTenant, loginAs, test } from '#test/qa/fixtures/tenant';

/**
 * APP-SRCH-01 — the command palette's search, row target and query reset.
 *
 * Case: `qa/cases/APP-SRCH-01.md`. `Ctrl+K` opens the palette; a query that
 * matches a card's text but not its deck name renders one row (card front as the
 * group heading, deck as the item); `Enter` opens that deck's page; `Esc` then a
 * reopen shows an empty input and no row; a nonsense query shows the empty copy.
 *
 * Tenant: `content` (`__tests__/qa/profiles/APP-SRCH-01.json`), seeded through
 * `env:run`: `bun run env:run -- bun scripts/qa-tenant.ts APP-SRCH-01 --fresh`.
 * The spec builds its own two decks and one card each through the product API and
 * deletes every deck carrying the case prefix (either locale) before it seeds, so
 * the tenant holds one content set per test.
 *
 * Walk (2026-12-08, `chore/palette-qa-and-docs` @ c65f23a74, built app on the
 * checkout's qa profile): the palette lists one `role=option` inside a
 * `role=group` named by the card front, the item text is the deck name, and the
 * empty copy is `Brak wyników` / `No results`. `Enter` pushes
 * `/app/flashcards/<deckId>` and the deck screen's `h2` is the deck name. The
 * walk found the order that matters: opening a row **unmounts the palette** (the
 * deck page remounts the shell), so a reopen after `Enter` cannot exercise the
 * close-reset. The reset step therefore runs before the navigation step, on a
 * palette that stayed mounted.
 *
 * Mutation (proves this spec can fail): `shouldFilter={false}` removed from
 * `CommandDialog` in `apps/web/src/components/layout/app-search.tsx`, so cmdk
 * filters by the item's `value` (`<card>:<deck>` ids), which never contains the
 * query. Rebuilt, the one-row assertion went red in both locales:
 *
 *   expect(locator).toHaveCount(expected) failed
 *   Locator: getByRole('dialog').getByRole('option')
 *   Expected: 1  Received: 0
 *
 * Removing `setQuery('')` from `handleOpenChange` instead turns the reopen step
 * red in both locales: the input keeps the query and the row comes back.
 *
 *   expect(locator).toHaveValue(expected) failed
 *   Locator: locator('[data-slot="command-input"]')
 *   Expected: ""  Received: "mitochondrium"
 */

const CASE = 'APP-SRCH-01';

/** Query present in a card's text, absent from both deck names. */
const QUERY = 'mitochondrium';
const NONSENSE = 'zzzqqqxyz';
const DECK_PREFIX = 'Talia komórki APP-SRCH-01';
const SECOND_DECK_PREFIX = 'Talia geografii APP-SRCH-01';
const CARD_FRONT = 'Mitochondrium wytwarza ATP';
const SECOND_CARD_FRONT = 'Stolica Polski to Warszawa';

const COPY = {
  pl: {
    deck: `${DECK_PREFIX} pl`,
    secondDeck: `${SECOND_DECK_PREFIX} pl`,
    noResults: 'Brak wyników',
  },
  en: {
    deck: `${DECK_PREFIX} en`,
    secondDeck: `${SECOND_DECK_PREFIX} en`,
    noResults: 'No results',
  },
} as const;

interface Envelope<T> {
  success: boolean;
  data: T;
}

interface DeckRow {
  id: string;
  name: string;
}

async function listDecks(page: Page): Promise<DeckRow[]> {
  const response = await page.request.get('/api/v1/flashcards/decks?limit=100');
  expect(response.ok(), `GET /api/v1/flashcards/decks → ${response.status()}`).toBe(true);
  return (await json<Envelope<{ items: DeckRow[] }>>(response)).data.items;
}

/** Delete every deck this case created in either locale, so a rerun or the other
 * locale's test starts from the same single-set content. */
async function resetDecks(page: Page): Promise<void> {
  const prefixes = Object.values(COPY).flatMap((copy) => [copy.deck, copy.secondDeck]);
  for (const deck of (await listDecks(page)).filter((row) =>
    prefixes.some((prefix) => row.name.startsWith(prefix)),
  )) {
    const response = await page.request.delete(`/api/v1/flashcards/decks/${deck.id}`);
    expect(response.ok(), `DELETE /api/v1/flashcards/decks/${deck.id} → ${response.status()}`).toBe(
      true,
    );
  }
}

/** Create a deck through the product API and return its id. */
async function createDeck(page: Page, name: string): Promise<string> {
  const response = await page.request.post('/api/v1/flashcards/decks', { data: { name } });
  expect(response.status(), `POST /api/v1/flashcards/decks → ${await response.text()}`).toBe(201);
  return (await json<Envelope<DeckRow>>(response)).data.id;
}

async function createCard(page: Page, deckId: string, front: string, back: string): Promise<void> {
  const response = await page.request.post('/api/v1/flashcards', { data: { deckId, front, back } });
  expect(response.status(), `POST /api/v1/flashcards → ${await response.text()}`).toBe(201);
}

for (const locale of ['pl', 'en'] as const) {
  test.describe(`@case:${CASE} @area:APP @prio:P2 command palette (${locale})`, () => {
    test(`finds a card by its text, opens its deck, and clears the query on close (${locale})`, async ({
      page,
    }) => {
      const tenant = loadTenant(CASE);
      const copy = COPY[locale];
      await loginAs(page, tenant, 'student', { locale });
      await resetDecks(page);

      const deckId = await createDeck(page, copy.deck);
      await createCard(page, deckId, CARD_FRONT, 'w procesie oddychania komórkowego');
      const secondDeckId = await createDeck(page, copy.secondDeck);
      await createCard(page, secondDeckId, SECOND_CARD_FRONT, 'największe miasto Polski');

      const dialog = page.getByRole('dialog');
      const input = page.locator('[data-slot="command-input"]');
      const rows = dialog.getByRole('option');
      const openPalette = async () => {
        await page.keyboard.press('Control+k');
        await expect(dialog).toBeVisible();
      };

      await page.goto('/app');
      await openPalette();

      await input.fill(QUERY);
      await expect(rows).toHaveCount(1);
      await expect(rows).toHaveAccessibleName(copy.deck);
      // The row's group is named by the card front: the query matched the card
      // text, and the deck name does not contain it.
      await expect(dialog.getByRole('group', { name: CARD_FRONT })).toHaveCount(1);

      // Close and reopen without navigating: the palette stays mounted, so the
      // kept query would resurface here (#1828). Order matters — a row activation
      // remounts the shell and would hide the reset.
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await openPalette();
      await expect(input).toHaveValue('');
      await expect(rows).toHaveCount(0);

      await input.fill(QUERY);
      await expect(rows).toHaveCount(1);
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/app/flashcards/${deckId}$`));
      await expect(page.getByRole('heading', { name: copy.deck, level: 2 })).toBeVisible();

      await openPalette();
      await input.fill(NONSENSE);
      await expect(dialog.getByText(copy.noResults, { exact: true })).toBeVisible();
      await expect(rows).toHaveCount(0);
    });
  });
}
