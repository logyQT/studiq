import { expect, type Page, test } from '@playwright/test';
import { z } from 'zod';
import { createQaSupabase } from '#test/helpers/db-admin';
import { fakeLlm, rolesOf } from '#test/qa/AI/fake-llm';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';

/**
 * STU-58 — Czat AI – zatwierdzanie zmian w bankach pytań.
 *
 * Case: approve one question bank creation and reject another through the chat
 * approval controls. Fixtures: `scripts/fake-llm/cases/STU-58.*.json`.
 *
 * Tenant: `bun scripts/qa-tenant.ts STU-58 --fresh` (`content` on `hub` with
 * `personalPlan: "plus"`).
 *
 * Walk: `/app/questions` loads the bank list query, the sidebar switches to
 * `/app/ai` without a reload, the approval card shows „Zatwierdź”/„Odrzuć”,
 * approval creates the bank and the sidebar link back to `/app/questions` shows
 * it from the refreshed cache; rejection writes no bank and the journal carries
 * the denied tool result.
 *
 * Mutation proof: flip `needsApproval` to false on `create_question_bank` — the
 * approval card is absent and the bank exists before any click
 * (`write-approval.test.ts` and `question-write-tools.test.ts` kill the same
 * line). Drop `questionKeys.all` from `invalidateAiMutationQueries` — the bank
 * card does not appear on `/app/questions` without a reload
 * (`ai-mutation-tools.test.ts` kills the same line).
 */

const CASE = 'STU-58';
const APPROVED_BANK = 'STU-58 Zatwierdzony Bank';
const REJECTED_BANK = 'STU-58 Odrzucony Bank';

const banksSchema = z.object({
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

async function openQuestionsFirst(page: Page): Promise<void> {
  await loginAs(page, loadTenant(CASE), 'student', {
    locale: 'pl',
    waitFor: /\/app(\/|$)/,
  });
  const loaded = page.waitForResponse(
    (response) =>
      response.url().includes('/api/v1/questions/banks') && response.request().method() === 'GET',
  );
  await page.goto('/app/questions');
  await loaded;
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder('Zapytaj Q').fill(text);
  await page.getByRole('button', { name: /^Wyślij/ }).click();
}

async function bankItems(page: Page): Promise<{ id: string; name: string; created_by?: string }[]> {
  const response = await page.request.get('/api/v1/questions/banks?limit=100');
  expect(response.ok()).toBe(true);
  return banksSchema.parse(await response.json()).data.items;
}

async function bankRows(name: string) {
  const db = createQaSupabase();
  const { data, error } = await db
    .from('question_banks')
    .select('id, name, created_by, organization_id, visibility')
    .eq('name', name);
  if (error) throw new Error(error.message);
  return data;
}

test.describe('@case:STU-58 @area:STU @prio:P2 AI chat approval of question bank writes', () => {
  test.beforeEach(async () => {
    await fakeLlm.reset();
  });

  test('approves a question bank creation and refreshes the question bank list', async ({
    page,
  }) => {
    await openQuestionsFirst(page);
    await page.getByRole('link', { name: 'Asystent Q', exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/ai$/);
    await expect(page.getByPlaceholder('Zapytaj Q')).toBeVisible();

    await send(page, 'STU-58 zatwierdź bank');
    await expect(page.getByText('Ta operacja wymaga zatwierdzenia')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zatwierdź' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Odrzuć' })).toBeVisible();
    expect((await bankItems(page)).map((bank) => bank.name)).not.toContain(APPROVED_BANK);
    expect(await bankRows(APPROVED_BANK)).toEqual([]);

    await page.getByRole('button', { name: 'Zatwierdź' }).click();
    await expect(page.getByText('Bank pytań został utworzony.')).toBeVisible();

    const created = (await bankItems(page)).find((bank) => bank.name === APPROVED_BANK);
    expect(created).toBeTruthy();
    expect(created?.created_by).toBe(loadTenant(CASE).users.student?.id);
    const rows = await bankRows(APPROVED_BANK);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: APPROVED_BANK,
      created_by: loadTenant(CASE).users.student?.id,
      organization_id: loadTenant(CASE).org?.id,
      visibility: 'personal',
    });

    await page.getByRole('link', { name: 'Pytania', exact: true }).first().click();
    await expect(page).toHaveURL(/\/app\/questions/);
    await expect(page.getByRole('heading', { name: APPROVED_BANK })).toBeVisible();

    const requests = await fakeLlm.requestsOf('STU-58:approve-create');
    expect(requests.map((entry) => entry.turn)).toEqual([0, 1]);
    const second = requests[1];
    expect(second && rolesOf(second).at(-1)).toBe('tool');
    const messages = sentSchema.parse(second?.request).messages;
    const toolContent = JSON.stringify(
      messages.filter((message) => message.role === 'tool').map((message) => message.content),
    );
    expect(toolContent).toContain('question_bank_created');
    expect(toolContent).toContain(created?.id ?? '');
  });

  test('rejects a question bank creation and keeps the database unchanged', async ({ page }) => {
    await openChat(page);
    await send(page, 'STU-58 odrzuć bank');
    await expect(page.getByText('Ta operacja wymaga zatwierdzenia')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Zatwierdź' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Odrzuć' })).toBeVisible();
    expect((await bankItems(page)).map((bank) => bank.name)).not.toContain(REJECTED_BANK);

    await page.getByRole('button', { name: 'Odrzuć' }).click();
    await expect(page.getByText('Odrzucono — nic nie zmieniono')).toBeVisible();
    await expect(page.getByText('Utworzenie banku pytań zostało anulowane.')).toBeVisible();

    expect((await bankItems(page)).map((bank) => bank.name)).not.toContain(REJECTED_BANK);
    expect(await bankRows(REJECTED_BANK)).toEqual([]);

    const requests = await fakeLlm.requestsOf('STU-58:reject-create');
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
