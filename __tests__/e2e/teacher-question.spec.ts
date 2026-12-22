import { t } from '#test/e2e/utils';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';

const createTitle = t('QuestionForm.create_title');
const saveButton = t('QuestionForm.create');

/** Open one of the tenant's seeded question banks by name. */
async function openBank(page: import('@playwright/test').Page, name = 'Bank A') {
  await page.goto('/edu/questions');

  await page.locator('.group:visible').filter({ hasText: name }).first().click();
  await page.waitForURL(/\/edu\/questions\/[0-9a-f-]{36}$/);
}

test.describe('Teacher Question Flow', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'teacher');
  });

  test('Teacher creates an MCQ question and sees it in the list', async ({ page }) => {
    await openBank(page);

    await page.getByRole('button', { name: t('QuestionBankDetail.create_question') }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: createTitle })).toBeVisible();

    // The dialog has two comboboxes (type Select + topics MultiSelect).
    await dialog.locator('[data-slot="select-trigger"]').click();
    await page.getByRole('option', { name: t('QuestionForm.multiple_choice') }).click();

    await dialog.getByPlaceholder(t('QuestionForm.question_placeholder')).fill('What is 2 + 2?');
    // #1173: a choice item needs a teaching-length explanation before it can be saved.
    await dialog
      .getByPlaceholder(t('QuestionForm.explanation_placeholder'))
      .fill(
        'Dodanie dwóch jedynek daje dwa, a dodanie dwóch dwójek daje cztery — to pierwszy krok do zrozumienia dodawania.',
      );

    await dialog.getByPlaceholder(/Answer 1|Odpowiedź 1/).fill('3');
    await dialog.getByRole('button', { name: t('QuestionForm.add_answer') }).click();
    await dialog.getByPlaceholder(/Answer 2|Odpowiedź 2/).fill('4');
    await dialog.locator('input[type="radio"]').nth(1).check();

    await dialog.getByRole('button', { name: saveButton }).click();
    await expect(page.locator('tbody').getByText('What is 2 + 2?').first()).toBeVisible();
  });
});
