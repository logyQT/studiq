import { t } from '#test/e2e/utils';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';

test.describe('Student Question Flow', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'student');
  });

  test('Student edits and deletes an own question', async ({ page }) => {
    const bankName = `QA370 Bank ${Date.now()}`;
    const questionContent = 'QA370 question content';
    const updatedContent = 'QA370 question content (edited)';

    await page.goto('/app/questions');

    // Create an own bank
    await page
      .getByRole('button', { name: t('QuestionBankManagement.new_bank') })
      .first()
      .click();
    const bankDialog = page.getByRole('dialog');
    await bankDialog.getByLabel(t('QuestionBankManagement.name_label')).fill(bankName);
    await bankDialog.getByRole('button', { name: t('Common.common_create') }).click();
    const bankNameCell = page.getByText(bankName).filter({ visible: true });
    await expect(bankNameCell.first()).toBeVisible({ timeout: 10000 });

    // Open the bank and create a question in it
    await bankNameCell.first().click();
    await page.waitForURL(/\/app\/questions\/[^/]+$/);
    await page.getByRole('button', { name: t('QuestionBankDetail.create_question') }).click();

    const formDialog = page.getByRole('dialog');
    await expect(
      formDialog.getByRole('heading', { name: t('QuestionForm.create_title') }),
    ).toBeVisible();
    // The dialog has two comboboxes: the question-type Select (first field) and the
    // topics MultiSelect. Target the type select explicitly.
    await formDialog.getByRole('combobox').first().click();
    await page.getByRole('option', { name: t('QuestionForm.open_answer') }).click();
    await formDialog.getByPlaceholder(t('QuestionForm.question_placeholder')).fill(questionContent);
    // #1173: an open item has no key, so it is saved with a model answer.
    await formDialog
      .getByPlaceholder(t('QuestionForm.model_answer_placeholder'))
      .fill(
        'Dobra odpowiedź wymienia trzy przyczyny i krótko uzasadnia każdą z nich, odwołując się do przykładu z lekcji.',
      );
    await formDialog.getByRole('button', { name: t('QuestionForm.create') }).click();
    await expect(page.getByText(t('QuestionForm.created'))).toBeVisible();
    await expect(page.locator('tbody').getByText(questionContent).first()).toBeVisible();

    // Own questions expose the authoring items *in addition* to the report item, all
    // in the row's one action menu.
    await page
      .getByRole('button', { name: t('A11y.more_actions_question') })
      .first()
      .click();
    await expect(page.getByRole('menuitem', { name: t('Common.common_edit') })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: t('Common.common_delete') })).toBeVisible();
    await expect(
      page.getByRole('menuitem', { name: t('QuestionBankDetail.menu_report') }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    // Edit. The row is re-rendered by the refetch that follows creation, and a
    // click issued in that window can be swallowed; retry until the dialog opens.
    // The retry stays on the row that holds `questionContent`, so a reorder cannot
    // make it edit another question.
    const questionRow = page.locator('tbody tr').filter({ hasText: questionContent });
    await expect(async () => {
      await questionRow.getByRole('button', { name: t('A11y.more_actions_question') }).click();
      await page.getByRole('menuitem', { name: t('Common.common_edit') }).click();
      await expect(
        formDialog.getByRole('heading', { name: t('QuestionForm.edit_title') }),
      ).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 10_000 });
    await formDialog.getByPlaceholder(t('QuestionForm.question_placeholder')).fill(updatedContent);
    await formDialog.getByRole('button', { name: t('QuestionForm.update') }).click();
    await expect(page.getByText(t('QuestionForm.updated'))).toBeVisible();
    await expect(page.locator('tbody').getByText(updatedContent).first()).toBeVisible();

    // Delete
    await page
      .getByRole('button', { name: t('A11y.more_actions_question') })
      .first()
      .click();
    await page.getByRole('menuitem', { name: t('Common.common_delete') }).click();
    const deleteDialog = page.getByRole('dialog');
    await expect(
      deleteDialog.getByRole('heading', { name: t('QuestionBankDetail.delete_title') }),
    ).toBeVisible();
    // #1839: the confirmation names the row it deletes, not a bare question.
    await expect(deleteDialog.getByRole('heading')).toContainText(updatedContent);
    await deleteDialog.getByRole('button', { name: t('Common.common_delete') }).click();
    await expect(page.getByText(t('QuestionForm.deleted'))).toBeVisible();
    await expect(page.locator('tbody').getByText(updatedContent)).not.toBeVisible();
  });
});
