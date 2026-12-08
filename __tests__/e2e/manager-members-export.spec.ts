import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'papaparse';
import { t } from '#test/e2e/utils';

/** The seeded manager filters the members to teachers and downloads only those, with their groups (#1348). */
async function openMembers(page: Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill('pass');
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  await page.waitForURL(/\/manage/, { timeout: 15_000 });
  await page.goto('/manage/members');
}

for (const [status, message] of [
  [422, 'ManageMembersPage.export_too_large'],
  [500, 'ManageMembersPage.export_failed'],
] as const) {
  test(`a ${status} answer to the export keeps the page and says why`, async ({ page }) => {
    await openMembers(page);
    await page.route('**/api/v1/organization/members/export**', (route) =>
      route.fulfill({ status, json: { success: false } }),
    );

    await page.getByRole('button', { name: t('ManageMembersPage.export_csv') }).click();

    await expect(page.getByText(t(message))).toBeVisible();
    await expect(page).toHaveURL(/\/manage\/members$/);
  });
}

test('the export holds only the filtered role', async ({ page }) => {
  await openMembers(page);

  await page.getByRole('combobox', { name: t('ManageMembersPage.role_filter') }).click();
  await page.getByRole('option', { name: /Teacher|Nauczyciel/ }).click();
  // The e-mail and the group badges of each row on screen: the file must say the same.
  const tableRows = page.getByRole('row').filter({ has: page.getByTestId('member-role') });
  await expect(tableRows.first()).toBeVisible();
  const shown = new Map<string, string[]>();
  for (const tableRow of await tableRows.all()) {
    const cells = tableRow.getByRole('cell');
    const email = (await cells.nth(0).locator('p').last().innerText()).trim();
    const groups = await cells.nth(2).locator('[data-slot="badge"]').allInnerTexts();
    shown.set(email, groups.map((name) => name.trim()).toSorted());
  }
  // Without a group on screen, the comparison of the groups would prove nothing.
  expect([...shown.values()].flat().length).toBeGreaterThan(0);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: t('ManageMembersPage.export_csv') }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^members-.+-\d{4}-\d{2}-\d{2}\.csv$/);

  const csv = (await readFile(await file.path(), 'utf8')).replace('\uFEFF', '');
  const { data } = parse<Record<string, string>>(csv, { header: true, skipEmptyLines: true });
  for (const row of data) expect(row.role).toMatch(/^(Teacher|Nauczyciel)$/);
  const exported = new Map(
    data.map((row) => [row.email, (row.groups ?? '').split(';').filter(Boolean).toSorted()]),
  );
  expect(data).toHaveLength(shown.size);
  expect(exported).toEqual(shown);
});
