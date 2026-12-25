import type { Page } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';

/**
 * #1189 — the held and view-only states of a bank are one quiet line under its name. The count
 * and the date are on the page without a click; who can edit opens on demand.
 */
const viewOnly = t('QuestionBankDetail.read_only_label');
const whoEdits = t('QuestionBankDetail.read_only_notice');

/** Opens Bank A as the student, with the held fields of the bank answer set by the test. */
async function openBank(page: Page, heldUntil: string | null) {
  await signIn(page, 'student');
  await page.route(/\/api\/v1\/questions\/banks\/[0-9a-f-]{36}$/, async (route) => {
    const response = await route.fetch();
    const body = await json<{ data: Record<string, unknown> }>(response);
    body.data.heldCount = 1;
    body.data.heldUntil = heldUntil;
    await route.fulfill({ response, json: body });
  });
  await page.goto('/app/questions');
  await page.getByText('Bank A', { exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Bank A' })).toBeVisible({ timeout: 10_000 });
}

for (const [device, width] of [
  ['a desktop', 1280],
  ['a phone', 375],
] as const) {
  test(`shows the held date on ${device} and opens who can edit on demand`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openBank(page, '2026-11-16T10:00:00.000Z');

    const held = page.getByTestId('held-notice');
    await expect(held).toContainText('1 question held until');
    await expect(held).toContainText('2026');
    await expect(page.getByText(whoEdits)).toBeHidden();

    const trigger = page.getByRole('button', { name: viewOnly });
    const box = await trigger.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);

    await trigger.hover();
    await expect(page.getByRole('dialog', { name: viewOnly })).toContainText(whoEdits);
    await page.mouse.move(0, 0);
    await expect(page.getByText(whoEdits)).toBeHidden();

    await trigger.focus();
    await expect(page.getByText(whoEdits)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText(whoEdits)).toBeHidden();

    // The card is open from the hover before the click, so no open timer is left to fire after Escape.
    await trigger.hover();
    await expect(page.getByRole('dialog', { name: viewOnly })).toContainText(whoEdits);
    await trigger.click();
    await expect(page.getByRole('dialog', { name: viewOnly })).toContainText(whoEdits);
    await page.keyboard.press('Escape');
    await expect(page.getByText(whoEdits)).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await expect(page.getByText(whoEdits)).toBeVisible();
  });
}

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('opens who can edit with a tap and closes it with a tap outside', async ({ page }) => {
    await openBank(page, null);

    await page.getByRole('button', { name: viewOnly }).tap();
    await expect(page.getByRole('dialog', { name: viewOnly })).toContainText(whoEdits);
    await page.getByRole('heading', { name: 'Bank A' }).tap();
    await expect(page.getByText(whoEdits)).toBeHidden();
  });
});

test('gives no date for a question held until it is released', async ({ page }) => {
  await openBank(page, null);

  await expect(page.getByTestId('held-notice')).toHaveText('1 question held until released');
});
