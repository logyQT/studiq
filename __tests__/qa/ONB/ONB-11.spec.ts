import type { APIRequestContext, Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';
import { expect, loadTenant, loginAs, test } from '#test/qa/fixtures/tenant';

/**
 * ONB-11 — personal content has an entry point after joining an organization
 * (#1711).
 *
 * Tenant: the `content` profile. Its student is already an org member, which is
 * the state the case starts from after the invitation is accepted:
 *
 *   bun scripts/qa-tenant.ts ONB-11 --profile content --fresh
 *
 * The pre-join bank is created through the real API while the session is in the
 * personal scope, so it is a NULL-org row exactly as a bank created before the
 * join is. The spec then switches back to the org, asserts the bank is absent,
 * and reaches it only through the switcher's Personal entry.
 */
const CASE = 'ONB-11';

const COPY = {
  pl: {
    heading: 'Moje pytania',
    personal: 'Osobiste',
    join: 'Dołącz do klasy',
    manage: 'Zarządzaj',
  },
  en: {
    heading: 'My Questions',
    personal: 'Personal',
    join: 'Join classroom',
    manage: 'Manage',
  },
} as const;

type Locale = keyof typeof COPY;

const TRIGGER = '[data-slot="sidebar-header"] button[data-sidebar="menu-button"]';

function switcher(page: Page) {
  return page.locator(TRIGGER).first();
}

function menu(page: Page) {
  return page.getByRole('menu');
}

/** The card whose heading names the bank (the grid renders a desktop and a mobile copy). */
function bankCard(page: Page, name: string) {
  return page
    .locator('main [data-slot="card"]')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
}

/** The page name the shell renders in the breadcrumb (the case's „Moje pytania”). */
function pageTitle(page: Page, label: string) {
  return page.getByRole('navigation', { name: 'breadcrumb' }).getByText(label, { exact: true });
}

async function createPersonalBank(
  request: APIRequestContext,
  orgId: string,
  bankName: string,
  questionContent: string,
): Promise<{ bankId: string }> {
  const personal = await request.post('/api/v1/me/orgs/switch', {
    data: { scope: 'personal' },
  });
  expect(personal.status(), 'switch to the personal scope').toBe(200);

  const bankRes = await request.post('/api/v1/questions/banks', { data: { name: bankName } });
  expect(bankRes.status(), `POST /questions/banks → ${await bankRes.text()}`).toBe(201);
  const bank = await json<{ data: { id: string } }>(bankRes);

  const questionRes = await request.post('/api/v1/questions', {
    data: {
      bankId: bank.data.id,
      type: 'mcq',
      content: questionContent,
      explanation: fixtureExplanation(CASE),
      answers: [
        { content: 'Odpowiedź poprawna', isCorrect: true, orderIndex: 0 },
        { content: 'Dystraktor', isCorrect: false, orderIndex: 1 },
      ],
    },
  });
  expect(questionRes.status(), `POST /questions → ${await questionRes.text()}`).toBe(201);

  const back = await request.post('/api/v1/me/orgs/switch', { data: { orgId } });
  expect(back.status(), 'switch back to the organization').toBe(200);

  return { bankId: bank.data.id };
}

async function runFlow(page: Page, locale: Locale, suffix: string): Promise<void> {
  const tenant = loadTenant(CASE);
  const copy = COPY[locale];
  expect(tenant.org, `${CASE} needs the content tenant's organization`).not.toBeNull();
  const orgId = tenant.org!.id;

  const bankName = `ONB-11 ${suffix} bank`;
  const questionContent = `ONB-11 ${suffix} — które rozwiązanie jest poprawne?`;

  await loginAs(page, tenant, 'student', {
    locale,
    activeOrgId: orgId,
    waitFor: /\/app(\/|$)/,
  });
  const { bankId } = await createPersonalBank(page.request, orgId, bankName, questionContent);

  // Org scope: the personal bank is gone from the list.
  await page.goto('/app/questions');
  await expect(pageTitle(page, copy.heading)).toBeVisible();
  await expect(page.getByText(bankName)).toHaveCount(0);

  // The switcher offers Personal and the entry reaches it.
  await switcher(page).click();
  await expect(menu(page).getByRole('menuitem', { name: copy.join })).toBeVisible();
  await menu(page).getByRole('menuitem', { name: copy.personal }).click();
  await expect(page).toHaveURL(/\/app$/, { timeout: 20_000 });
  // The chosen scope is the trigger's own label, not the organization name.
  await expect(switcher(page)).toContainText(copy.personal);

  // Personal scope: the bank is listed and its question loads.
  await page.goto('/app/questions');
  await expect(pageTitle(page, copy.heading)).toBeVisible();
  const card = bankCard(page, bankName);
  await expect(card, 'the personal bank is in the personal list').toBeVisible();
  await card.getByRole('button', { name: copy.manage, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/questions/${bankId}$`));
  await expect(page.getByText(questionContent)).toBeVisible();

  // Back to the organization: the bank is gone again.
  await switcher(page).click();
  await menu(page)
    .getByRole('menuitem', { name: new RegExp(tenant.org!.name) })
    .click();
  await page.goto('/app/questions');
  await expect(pageTitle(page, copy.heading)).toBeVisible();
  await expect(page.getByText(bankName)).toHaveCount(0);
}

test.describe('ONB-11 — personal scope after joining an organization', () => {
  test('reaches pre-join content through the switcher in Polish', async ({ page }) => {
    await runFlow(page, 'pl', `${Date.now()}-pl`);
  });

  test('reaches pre-join content through the switcher in English', async ({ page }) => {
    await runFlow(page, 'en', `${Date.now()}-en`);
  });

  test('a manager is offered no personal workspace', async ({ page }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.org, `${CASE} needs the content tenant's organization`).not.toBeNull();

    await loginAs(page, tenant, 'manager', {
      locale: 'pl',
      activeOrgId: tenant.org!.id,
      waitFor: /\/manage(\/|$)/,
    });

    await switcher(page).click();
    const personal = menu(page).getByRole('menuitem', { name: COPY.pl.personal });
    await expect(personal).toHaveCount(0);
  });
});
