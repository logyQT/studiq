import { expect, type Page, test } from '@playwright/test';
import { z } from 'zod';
import { fakeLlm, rolesOf } from '#test/qa/AI/fake-llm';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';

/**
 * STU-57 — Czat AI – zatwierdzanie zmian w istniejących taliach i fiszkach.
 *
 * Case: approve one deck creation and reject another through the chat approval
 * controls. Fixtures: `scripts/fake-llm/cases/STU-57.*.json`.
 *
 * Tenant: `bun scripts/qa-tenant.ts STU-57 --fresh` (`content` on `hub` with
 * `personalPlan: "plus"`).
 *
 * Walk: `/app/flashcards` loads the deck query, the sidebar switches to
 * `/app/ai` without a reload, the approval card shows „Zatwierdź”/„Odrzuć”,
 * approval creates the deck and the sidebar link back to `/app/flashcards`
 * shows it from the refreshed cache; rejection writes no deck and the journal
 * carries the denied tool result.
 *
 * Mutation proof: flip `needsApproval` to false on `create_deck` — the approval
 * card is absent and the deck exists before any click (`write-approval.test.ts`
 * kills the same line). Flip the rejection response to approved — the rejected
 * deck appears.
 */

const CASE = 'STU-57';
const APPROVED_DECK = 'STU-57 Zatwierdzona Talia';
const REJECTED_DECK = 'STU-57 Odrzucona Talia';

const decksSchema = z.object({
  data: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        created_by: z.string().optional(),
      }),
    ),
  }),
});

const sentSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
});

async function openChat(page: Page): Promise<void> {
  await loginAs(page, loadTenant(CASE), 'student', {
    locale: 'pl',
    waitFor: /\/app(\/|$)/,
  });
  await page.goto('/app/ai');
  await expect(page.getByPlaceholder('Zapytaj Q')).toBeVisible();
}

async function openFlashcardsFirst(page: Page): Promise<void> {
  await loginAs(page, loadTenant(CASE), 'student', {
    locale: 'pl',
    waitFor: /\/app(\/|$)/,
  });
  const loaded = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/flashcards/decks') && response.request().method() === 'GET',
  );
  await page.goto('/app/flashcards');
  await loaded;
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder('Zapytaj Q').fill(text);
  await page.getByRole('button', { name: /^Wyślij/ }).click();
}

async function deckItems(page: Page): Promise<{ id: string; name: string; created_by?: string }[]> {
  const response = await page.request.get('/api/v1/flashcards/decks');
  expect(response.ok()).toBe(true);
  return decksSchema.parse(await response.json()).data.items;
}

test.describe('@case:STU-57 @area:STU @prio:P2 AI chat approval of flashcard writes', () => {
  test.beforeEach(async () => {
    await fakeLlm.reset();
  });

  test('approves a deck creation and refreshes the deck list', async ({ page }) => {
    await openFlashcardsFirst(page);
    await page.getByRole('link', { name: 'Asystent Q', exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/ai$/);
    await expect(page.getByPlaceholder('Zapytaj Q')).toBeVisible();

    await send(page, 'STU-57 zatwierdź talię');
    await expect(page.getByText('Ta operacja wymaga zatwierdzenia')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zatwierdź' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Odrzuć' })).toBeVisible();
    expect((await deckItems(page)).map((deck) => deck.name)).not.toContain(APPROVED_DECK);

    await page.getByRole('button', { name: 'Zatwierdź' }).click();
    await expect(page.getByText('Talia została utworzona.')).toBeVisible();

    const created = (await deckItems(page)).find((deck) => deck.name === APPROVED_DECK);
    expect(created).toBeTruthy();
    expect(created?.created_by).toBe(loadTenant(CASE).users.student?.id);

    await page.getByRole('link', { name: 'Fiszki', exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/flashcards/);
    await expect(page.getByRole('heading', { name: APPROVED_DECK })).toBeVisible();

    const requests = await fakeLlm.requestsOf('STU-57:approve-create');
    expect(requests.map((entry) => entry.turn)).toEqual([0, 1]);
    const second = requests[1];
    expect(second && rolesOf(second).at(-1)).toBe('tool');
    const messages = sentSchema.parse(second?.request).messages;
    const toolContent = JSON.stringify(
      messages.filter((message) => message.role === 'tool').map((message) => message.content),
    );
    expect(toolContent).toContain('deck_created');
    expect(toolContent).toContain(created?.id ?? '');
  });

  test('rejects a deck creation and keeps the database unchanged', async ({ page }) => {
    await openChat(page);
    await send(page, 'STU-57 odrzuć talię');
    await expect(page.getByText('Ta operacja wymaga zatwierdzenia')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zatwierdź' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Odrzuć' })).toBeVisible();

    await page.getByRole('button', { name: 'Odrzuć' }).click();
    await expect(page.getByText('Odrzucono — nic nie zmieniono')).toBeVisible();
    await expect(page.getByText('Utworzenie talii zostało anulowane.')).toBeVisible();

    expect((await deckItems(page)).map((deck) => deck.name)).not.toContain(REJECTED_DECK);

    const requests = await fakeLlm.requestsOf('STU-57:reject-create');
    expect(requests.map((entry) => entry.turn)).toEqual([0, 1]);
    const second = requests[1];
    expect(second && rolesOf(second).at(-1)).toBe('tool');
    const messages = sentSchema.parse(second?.request).messages;
    const toolContent = JSON.stringify(
      messages.filter((message) => message.role === 'tool').map((message) => message.content),
    );
    expect(toolContent).toContain('Tool call execution denied.');
  });
});
