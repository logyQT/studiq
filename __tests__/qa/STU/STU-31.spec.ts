import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { createQaSupabase } from '#test/helpers/db-admin';
import { loadTenant, loginAs, type QaTenant } from '#test/qa/fixtures/tenant';
import { FIXTURE_EXPLANATION, FIXTURE_MODEL_ANSWER } from '#test/helpers/question-text';

/**
 * STU-31 — the student's question-bank list (`/app/questions`).
 *
 * Case: a student opens `/app/questions` and works the toolbar — the scope select
 * („Wszystkie” / „Moje”), the group filter („Dowolna grupa” / „Moje grupy”), the
 * „Szukaj banków…” search and the sort select.
 *
 * Tenant (deterministic, `content` profile, a fresh run suffix per independent run):
 *
 *   bun scripts/qa-tenant.ts STU-31 --fresh
 *
 * gives the organization `qa-stu-31-<suffix>` with a manager, an educator and the
 * student under test, plus the default group `G1` — all ids derived from
 * `tenantKey('qa/cases/STU-31.md', 'STU-31#<suffix>', 'qa-shared')` +
 * `tenantId(key, entity)`. The legacy `student-classroom@dev.local` seed is never
 * used.
 *
 * The profile seeds the graph only, so the case's content is built here through the
 * product API inside this tenant:
 * 1. Two group banks authored by the tenant's manager — the seeded default group's
 *    `teacher` member (the seeder enrols the tenant educator as a group `member`, so
 *    the educator cannot share content to the group). They reproduce the case's
 *    „Historia” (4 questions: 2 multiple-choice, 1 true/false, 1 open) and
 *    „Geografia i Nauka” (6 questions: 2/2/2), shared with `G1`.
 * 2. One personal bank owned by the student, so both the „Moje” scope and the group
 *    filter's narrowing are observable — with only the two group banks, „Moje” is
 *    empty and the group filter matches the unfiltered list.
 *
 * CI seeds a case tenant once and Playwright retries reuse it, so the test first
 * deletes this tenant's own question banks (questions and `bank_groups` cascade) and
 * rebuilds them: a retry must never depend on, or trip over, what the previous
 * attempt left behind (including the plan's bank quota).
 *
 * Acceptance points (walked on the shared app, Polish UI, 2026-10-29):
 * 1. Both group banks are listed (counts verified through the API) with a static
 *    group avatar; the student owns neither, so each card
 *    offers the read-only action „Podgląd banku” (never „Zarządzaj”). The
 *    student's own bank shows „Zarządzaj” instead.
 * 2. The scope select offers exactly „Wszystkie” and „Moje” — the retired „Grupy”
 *    scope is gone (the API rejects its `groupFilter` parameter with a 422).
 * 3. „Moje” narrows the list to the student's own bank; „Wszystkie” restores all.
 * 4. The search „Szukaj banków...” narrows on the bank name, and a miss shows
 *    „Nie znaleziono banków dla „<query>”” with a „Wyczyść filtry” action that
 *    restores the unfiltered list.
 * 5. Sorting works: „Nazwa (A-Z)” orders the cards Geografia → Historia → Moje, and
 *    „Nazwa (Z-A)” reverses that.
 * 6. The group filter lists the student's group; selecting it (or pressing
 *    „Moje grupy”) keeps only the banks shared with that group and drops the
 *    student's personal bank.
 *
 * Polish copy is asserted because the case quotes the Polish UI; the fixture pins
 * `NEXT_LOCALE=pl` so a locale cookie from another case cannot change it.
 */

const CASE = 'STU-31';

/** Polish copy from `QuestionBankManagement` (pl.json) and the walk. */
const COPY = {
  filters: 'Filtry',
  ownerMine: 'Moje',
  groups: 'Grupy',
  /** The retired scope value that must not come back as an option (#595). */
  search: 'Szukaj banków...',
  sortNewest: 'Od najnowszych',
  sortNameAsc: 'Nazwa (A-Z)',
  sortNameDesc: 'Nazwa (Z-A)',
  viewBank: 'Podgląd banku',
  manageBank: 'Zarządzaj',
  noResultsForFilters: 'Nie znaleziono banków dla wybranych filtrów',
  noResultsFor: (query: string) => `Nie znaleziono banków dla „${query}”`,
  clearFilters: 'Wyczyść filtry',
} as const;

type QuestionType = 'mcq' | 'true_false' | 'open';

interface GroupBankSpec {
  name: string;
  description: string;
  /** Question mix from the case's seed (Historia 2 WW / 1 P-F / 1 open, Geografia 2/2/2). */
  types: QuestionType[];
}

const GROUP_BANKS: GroupBankSpec[] = [
  {
    name: 'Historia',
    description: 'Historia — średniowiecze',
    types: ['mcq', 'mcq', 'true_false', 'open'],
  },
  {
    name: 'Geografia i Nauka',
    description: 'Geografia i nauka',
    types: ['mcq', 'mcq', 'true_false', 'true_false', 'open', 'open'],
  },
];

/** The student's own personal bank; the reason „Moje” and the group filter differ. */
const OWN_BANK = { name: 'Moje notatki STU-31' } as const;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

/** A visible bank card, addressed by its own heading. */
function bankCard(page: Page, name: string) {
  return page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
}

/** The card headings in render order (only the desktop body is visible). */
function bankTitles(page: Page) {
  return page.locator('[data-slot="card"] h3:visible');
}

/**
 * Retry-safety: CI seeds a case tenant once and reuses it for every retry, so a
 * failed attempt leaves its banks behind — and the student's plan only allows five.
 * Delete just this tenant organization's banks (questions and `bank_groups`
 * cascade); the destructive steps of another tenant are never touched.
 */
async function resetTenantBanks(tenant: QaTenant): Promise<void> {
  if (!tenant.org) throw new Error(`${CASE} tenant has no organization to reset`);
  const db = createQaSupabase();
  const deleted = await db
    .from('question_banks')
    .delete()
    .eq('organization_id', tenant.org.id)
    .select('id');
  expect(
    deleted.error,
    `delete ${CASE} tenant question banks: ${deleted.error?.message ?? ''}`,
  ).toBeNull();
}

async function createQuestion(
  page: Page,
  bankId: string,
  content: string,
  type: QuestionType,
): Promise<void> {
  const answers =
    type === 'open'
      ? []
      : type === 'true_false'
        ? [
            { content: 'Prawda', isCorrect: true, orderIndex: 0 },
            { content: 'Fałsz', isCorrect: false, orderIndex: 1 },
          ]
        : [
            { content: 'Odpowiedź A', isCorrect: true, orderIndex: 0 },
            { content: 'Odpowiedź B', isCorrect: false, orderIndex: 1 },
          ];

  const response = await page.request.post('/api/v1/questions', {
    // R16/R17: the artefact the item's type requires.
    data: {
      bankId,
      type,
      content,
      ...(type === 'open'
        ? { modelAnswer: FIXTURE_MODEL_ANSWER }
        : { explanation: FIXTURE_EXPLANATION }),
      answers,
    },
  });
  const text = await response.text();
  expect(response.status(), `POST /api/v1/questions (${content}) → ${text}`).toBe(201);
  const body = await json<ApiEnvelope<{ id: string; type: string }>>(response);
  expect(body.data.type, `„${content}” keeps its type`).toBe(type);
}

/** One group bank (with its questions) authored by the tenant's group teacher. */
async function seedGroupBank(page: Page, tenant: QaTenant, spec: GroupBankSpec): Promise<void> {
  const response = await page.request.post('/api/v1/questions/banks', {
    data: {
      name: spec.name,
      description: spec.description,
      visibility: 'group',
      groupIds: [tenant.group!.id],
    },
  });
  const text = await response.text();
  expect(response.status(), `POST /api/v1/questions/banks (${spec.name}) → ${text}`).toBe(201);
  const bank = (
    await json<ApiEnvelope<{ id: string; visibility: string; groupIds: string[] }>>(response)
  ).data;
  expect(bank.visibility, `„${spec.name}” is a group bank`).toBe('group');
  expect(bank.groupIds, `„${spec.name}” is shared with the tenant group`).toEqual([
    tenant.group!.id,
  ]);

  for (const [index, type] of spec.types.entries()) {
    await createQuestion(page, bank.id, `${spec.name} — pytanie ${index + 1}`, type);
  }
}

/**
 * Close the filter popover. The pointer has to leave the „Grupy” row first: while
 * it rests there the hover flyout reopens after every Escape, and Escape is spent
 * closing that layer instead of the popover.
 */
async function closeFilterPopover(page: Page): Promise<void> {
  const content = page.locator('[data-slot="popover-content"]');
  // The pointer has to leave the „Grupy” row first: while it rests there the hover
  // flyout reopens after every Escape, and Escape is spent closing that layer.
  await page.mouse.move(0, 0);
  for (let attempt = 0; attempt < 3 && (await content.count()) > 0; attempt += 1) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  await expect(content).toHaveCount(0);
}

test.describe('@case:STU-31 @area:STU @prio:P2 student question banks', () => {
  test('lists the group banks with read-only actions and filters them', async ({ page }) => {
    test.setTimeout(120_000);

    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} runs on the content tenant profile`).toBe('content');
    expect(
      tenant.runSuffix,
      'seed with --fresh: every independent run owns a new tenant',
    ).toBeTruthy();
    expect(tenant.org, 'the student under test belongs to the tenant organization').toBeTruthy();
    expect(tenant.group, 'the case needs the tenant default group').toBeTruthy();
    expect(tenant.users.manager, `${CASE} seeds the group teacher account`).toBeTruthy();
    expect(tenant.users.student, `${CASE} seeds the student under test`).toBeTruthy();

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // ── Prerequisite: the tenant graph, with no bank left from a retry ───────
    await resetTenantBanks(tenant);

    await loginAs(page, tenant, 'manager', { locale: 'pl', waitFor: /\/manage(\/|$)/ });
    for (const spec of GROUP_BANKS) {
      await seedGroupBank(page, tenant, spec);
    }

    await loginAs(page, tenant, 'student', { locale: 'pl', waitFor: /\/app(\/|$)/ });
    const ownBank = await page.request.post('/api/v1/questions/banks', {
      data: { name: OWN_BANK.name },
    });
    expect(ownBank.status(), 'POST /api/v1/questions/banks (the student’s own bank)').toBe(201);

    // Counts stay in the API; cards show no counters.
    const countsResponse = await page.request.get('/api/v1/questions/banks?limit=100');
    expect(countsResponse.status(), 'GET /api/v1/questions/banks').toBe(200);
    const countBanks = (
      await json<ApiEnvelope<{ items: { name: string; question_count: number }[] }>>(countsResponse)
    ).data.items;
    for (const spec of GROUP_BANKS) {
      expect(
        countBanks.find((bank) => bank.name === spec.name)?.question_count,
        `„${spec.name}” counts its questions in the API`,
      ).toBe(spec.types.length);
    }
    expect(
      countBanks.find((bank) => bank.name === OWN_BANK.name)?.question_count,
      'the student’s own bank starts empty',
    ).toBe(0);

    // ── Step 1: open /app/questions ─────────────────────────────────────────
    const response = await page.goto('/app/questions');
    expect(response?.status(), 'GET /app/questions').toBe(200);
    await expect(page).toHaveURL(/\/app\/questions$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');

    // The toolbar the case exercises: one filter control, search, sort.
    const filters = page.getByRole('button', { name: COPY.filters, exact: true });
    const filterRow = (name: string) => page.getByRole('option', { name, exact: true });
    const groupRow = (name: string) =>
      page.locator('[data-slot="hover-card-content"]').getByRole('button', { name, exact: true });

    await expect(filters).toBeVisible();
    await expect(filters).toContainText(COPY.filters);
    await expect(page.getByPlaceholder(COPY.search)).toBeVisible();
    await expect(
      page.locator('[data-slot="select-trigger"]').filter({ hasText: COPY.sortNewest }),
    ).toBeVisible();

    // ── Step 2a: the group banks and their read-only actions ────────────────
    for (const spec of GROUP_BANKS) {
      const card = bankCard(page, spec.name);
      await expect(card, `„${spec.name}” is listed once`).toHaveCount(1);
      await expect(
        card.getByRole('img', { name: `Udostępniono grupie ${tenant.group!.name}` }),
        `„${spec.name}” carries its group avatar`,
      ).toHaveCount(1);
      // The student does not own these banks: the card offers the read-only action.
      await expect(
        card.getByRole('button', { name: COPY.viewBank, exact: true }),
        `„${spec.name}” offers „${COPY.viewBank}”`,
      ).toBeVisible();
      await expect(
        card.getByRole('button', { name: COPY.manageBank, exact: true }),
        `„${spec.name}” is not editable by the student`,
      ).toHaveCount(0);
    }

    // The student's own bank is the contrasting write path, and proves the „Moje”
    // scope below has something to show.
    const ownCard = bankCard(page, OWN_BANK.name);
    await expect(ownCard, 'the student’s own bank is listed').toHaveCount(1);
    await expect(
      ownCard.getByRole('img', { name: `Udostępniono grupie ${tenant.group!.name}` }),
      'the student’s own bank has no group avatar',
    ).toHaveCount(0);
    await expect(
      ownCard.getByRole('button', { name: COPY.manageBank, exact: true }),
      'the student manages their own bank',
    ).toBeVisible();
    await expect(
      ownCard.getByRole('button', { name: COPY.viewBank, exact: true }),
      'the own bank is not read-only',
    ).toHaveCount(0);

    // ── Step 2b: the owner filter — „Moje”, and the retired scope stays out ──
    await filters.click();
    await expect(filterRow(COPY.ownerMine)).toHaveAttribute('aria-checked', 'false');
    await expect(
      page.getByRole('option', { name: 'Udostępnione', exact: true }),
      'the retired shared scope is not offered',
    ).toHaveCount(0);

    await filterRow(COPY.ownerMine).click();
    await closeFilterPopover(page);
    await expect(page.locator('[data-slot="card"]'), '„Moje” keeps only the own bank').toHaveCount(
      1,
    );
    await expect(bankCard(page, OWN_BANK.name)).toBeVisible();
    for (const spec of GROUP_BANKS) {
      await expect(bankCard(page, spec.name), `„${spec.name}” is not owned`).toHaveCount(0);
    }

    // Turning „Moje” off restores every bank.
    await filters.click();
    await filterRow(COPY.ownerMine).click();
    await closeFilterPopover(page);
    await expect(page.locator('[data-slot="card"]'), 'unfiltered restores every bank').toHaveCount(
      3,
    );
    await expect(filters).toContainText(COPY.filters);

    // ── Step 2c: the search ─────────────────────────────────────────────────
    const search = page.getByPlaceholder(COPY.search);
    await search.fill('Hist');
    await expect(
      page.locator('[data-slot="card"]'),
      'the search narrows on the bank name',
    ).toHaveCount(1);
    await expect(bankCard(page, 'Historia')).toBeVisible();

    await search.fill('Biologia');
    await expect(page.getByText(COPY.noResultsFor('Biologia'), { exact: true })).toBeVisible();
    await expect(page.locator('[data-slot="card"]'), 'a miss renders no bank card').toHaveCount(0);

    await page.getByRole('button', { name: COPY.clearFilters, exact: true }).click();
    await expect(
      page.locator('[data-slot="card"]'),
      '„Wyczyść filtry” restores the list',
    ).toHaveCount(3);
    await expect(search).toHaveValue('');
    await expect(filters).toContainText(COPY.filters);

    // ── Step 2d: sorting ────────────────────────────────────────────────────
    await page.locator('[data-slot="select-trigger"]').filter({ hasText: COPY.sortNewest }).click();
    await page.getByRole('option', { name: COPY.sortNameAsc, exact: true }).click();
    await expect(bankTitles(page), '„Nazwa (A-Z)” orders the cards by name').toHaveText([
      'Geografia i Nauka',
      'Historia',
      OWN_BANK.name,
    ]);

    await page
      .locator('[data-slot="select-trigger"]')
      .filter({ hasText: COPY.sortNameAsc })
      .click();
    await page.getByRole('option', { name: COPY.sortNameDesc, exact: true }).click();
    await expect(bankTitles(page), '„Nazwa (Z-A)” reverses the order').toHaveText([
      OWN_BANK.name,
      'Historia',
      'Geografia i Nauka',
    ]);

    // ── Step 2e: the group filter ───────────────────────────────────────────
    await filters.click();
    const groupsRow = filterRow(COPY.groups);
    await expect(groupsRow).toHaveAttribute('aria-checked', 'false');
    // The student's groups live in the flyout beside the list.
    await groupsRow.hover();
    await expect(groupRow(tenant.group!.name), 'the filter offers the student’s group').toHaveCount(
      1,
    );
    await groupRow(tenant.group!.name).click();
    await closeFilterPopover(page);

    // The student belongs to exactly one group, so picking it selects every own
    // group and the chip reads „Grupy” rather than the group's name.
    await expect(filters).toContainText(COPY.groups);
    await expect(
      page.locator('[data-slot="card"]'),
      'the group filter keeps only the banks shared with the group',
    ).toHaveCount(2);
    for (const spec of GROUP_BANKS) {
      await expect(
        bankCard(page, spec.name),
        `„${spec.name}” is shared with the group`,
      ).toBeVisible();
    }
    await expect(
      bankCard(page, OWN_BANK.name),
      'the student’s personal bank is outside the group',
    ).toHaveCount(0);

    // Clearing the group selection restores the full list.
    await filters.click();
    await expect(groupsRow).toHaveAttribute('aria-checked', 'true');
    await groupsRow.click();
    await closeFilterPopover(page);
    await expect(filters).toContainText(COPY.filters);
    await expect(page.locator('[data-slot="card"]')).toHaveCount(3);

    // „Grupy” is the same selection in one click, shown as the dimension's chip.
    await filters.click();
    await groupsRow.click();
    await closeFilterPopover(page);
    await expect(filters).toContainText(COPY.groups);
    await expect(page.locator('[data-slot="card"]')).toHaveCount(2);
    await expect(bankCard(page, OWN_BANK.name)).toHaveCount(0);

    // ── Adjacent regression: the retired „Grupy” scope stays rejected ───────
    const retired = await page.request.get('/api/v1/questions/banks?groupFilter=mine');
    expect(retired.status(), 'GET /api/v1/questions/banks?groupFilter=mine').toBe(422);
    const retiredBody = await json<{ error?: string }>(retired);
    expect(retiredBody.error).toBe('UNPROCESSABLE_ENTITY');

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });
});
