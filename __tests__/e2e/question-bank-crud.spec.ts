import type { Page } from '@playwright/test';
import { sidebarLink, t } from '#test/e2e/utils';
import { expect, test } from '#test/e2e/fixtures/tenant';

const newBankButton = t('QuestionBankManagement.new_bank');
const editBankTitle = t('QuestionBankManagement.edit_bank');
const deleteBankTitle = t('QuestionBankManagement.delete_title');
const bankUpdated = t('QuestionBankManagement.bank_updated');
const bankDeleted = t('QuestionBankManagement.bank_deleted');
const editItem = t('Common.common_edit');
const deleteItem = t('Common.common_delete');
const selectItem = t('QuestionBankManagement.select_banks');
const createButton = t('Common.common_create');
const updateButton = t('Common.common_update');

function uniqueBankName(prefix: string) {
  return `QA371 ${prefix} ${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
}

function visibleBankName(page: Page, name: string) {
  return page.getByText(name, { exact: true }).filter({ visible: true }).first();
}

function cardFor(page: Page, name: string) {
  return page.locator('.group').filter({ hasText: name }).first();
}

function cardMenuTrigger(page: Page, name: string) {
  return cardFor(page, name)
    .locator('button')
    .filter({ has: page.locator('svg.lucide-ellipsis-vertical') })
    .filter({ visible: true })
    .first();
}

async function openCardMenu(page: Page, name: string) {
  await cardFor(page, name).hover();
  await cardMenuTrigger(page, name).click();
}

// Client-side navigation from the already-hydrated dashboard: a full page load
// right after login can still remount the screen and drop dialog state.
async function openBanksPage(page: Page) {
  await sidebarLink(page, 'DashboardLayout.edu_questions').click();
  await page.waitForURL(/\/edu\/questions/);
  await expect(page.getByRole('button', { name: newBankButton }).first()).toBeVisible();
}

async function createBank(page: Page, name: string) {
  await page.getByRole('button', { name: newBankButton }).first().click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: newBankButton })).toBeVisible();

  await page.locator('#bank-name').fill(name);
  await dialog.getByRole('button', { name: createButton }).click();

  await expect(dialog).not.toBeVisible();
  await expect(visibleBankName(page, name)).toBeVisible({ timeout: 10_000 });
}

async function deleteBankFromMenu(page: Page, name: string) {
  await openCardMenu(page, name);
  await page.getByRole('menuitem', { name: deleteItem }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: deleteBankTitle })).toBeVisible();
  await dialog.getByRole('button', { name: deleteItem }).click();

  await expect(page.getByText(bankDeleted).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(name, { exact: true })).toHaveCount(0);
}

test.describe('Question bank card menu', () => {
  test.beforeEach(async ({ page, loginAs }) => {
    await loginAs('teacher');
    await openBanksPage(page);
  });

  test('Edit from the card menu updates the bank without leaving the list', async ({ page }) => {
    const name = uniqueBankName('Edit');
    const renamed = `${name} renamed`;
    await createBank(page, name);

    await openCardMenu(page, name);
    await page.getByRole('menuitem', { name: editItem }).click();

    // Regression #371: activating the item must not bubble to the clickable card
    // (which would router.push to the bank detail and unmount the dialog).
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: editBankTitle })).toBeVisible();
    await expect(page).toHaveURL(/\/edu\/questions\/?$/);

    await page.locator('#bank-name').fill(renamed);
    await dialog.getByRole('button', { name: updateButton }).click();

    await expect(page.getByText(bankUpdated).first()).toBeVisible({ timeout: 10_000 });
    await expect(dialog).not.toBeVisible();
    await expect(visibleBankName(page, renamed)).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/edu\/questions\/?$/);

    // The propagation barrier lives inside the portaled menu only: the card body
    // must still navigate to the bank detail page.
    await cardFor(page, renamed).click({ position: { x: 24, y: 24 } });
    await expect(page).toHaveURL(/\/edu\/questions\/[0-9a-f-]{36}/);
    await page.goBack();
    await expect(visibleBankName(page, renamed)).toBeVisible({ timeout: 10_000 });

    await deleteBankFromMenu(page, renamed);
  });

  test('Select from the card menu still enters bulk selection', async ({ page }) => {
    const name = uniqueBankName('Select');
    await createBank(page, name);

    await openCardMenu(page, name);
    await page.getByRole('menuitem', { name: selectItem }).click();

    await expect(page).toHaveURL(/\/edu\/questions\/?$/);
    await expect(cardFor(page, name).getByRole('checkbox')).toBeChecked();

    // Escape leaves selection mode so the card menu is reachable for cleanup.
    await page.keyboard.press('Escape');
    await expect(cardMenuTrigger(page, name)).toBeVisible();

    await deleteBankFromMenu(page, name);
  });
});
