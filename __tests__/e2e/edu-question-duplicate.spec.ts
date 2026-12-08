import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';

/**
 * The teacher copies a question in the same bank to write a variant (#1357): Duplicate makes the
 * copy, opens it in the editor with "(copy)" in front, and the bank then holds both items. A
 * student who only reads the bank is not offered the copy.
 */

const duplicateAction = t('QuestionBankDetail.menu_duplicate');
const ORIGINAL = 'What is 2 + 2?';
const VARIANT = '(copy) What is 3 + 4?';

/** Open one row's action menu; every row's trigger has the same accessible name. */
async function openRowMenu(page: Page) {
  await page
    .getByRole('button', { name: t('A11y.more_actions_question') })
    .first()
    .click();
}

interface Item {
  id: string;
  content: string;
  explanation: string | null;
  question_answers: Array<{ content: string; is_correct: boolean }>;
}

/** A bank with one choice question, made through the API as the signed-in teacher. */
async function seedBank(
  page: Page,
  visibility: { visibility: 'group'; groupIds: string[] } | null,
) {
  const bank = await page.request.post('/api/v1/questions/banks', {
    data: { name: 'Variants', ...(visibility ?? {}) },
  });
  expect(bank.ok(), await bank.text()).toBe(true);
  const bankId = (await json<{ data: { id: string } }>(bank)).data.id;
  const question = await page.request.post('/api/v1/questions', {
    data: {
      bankId,
      type: 'mcq',
      content: ORIGINAL,
      explanation: fixtureExplanation('e2e-duplicate'),
      answers: [
        { content: '3', isCorrect: false, orderIndex: 0 },
        { content: '4', isCorrect: true, orderIndex: 1 },
      ],
    },
  });
  expect(question.ok(), await question.text()).toBe(true);
  return bankId;
}

async function listItems(page: Page, bankId: string): Promise<Item[]> {
  const response = await page.request.get(`/api/v1/questions?bankId=${bankId}`);
  expect(response.ok()).toBe(true);
  return (await json<{ data: Item[] }>(response)).data;
}

test.describe('duplicate a question', () => {
  test('Duplicate opens the copy in the editor, and the bank holds both items', async ({
    page,
  }) => {
    await signIn(page, 'teacher');
    const bankId = await seedBank(page, null);
    await page.goto(`/edu/questions/${bankId}`);

    await openRowMenu(page);
    await page.getByRole('menuitem', { name: duplicateAction }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: t('QuestionForm.edit_title') })).toBeVisible();
    const content = dialog.getByPlaceholder(t('QuestionForm.question_placeholder'));
    await expect(content).toHaveValue(`(copy) ${ORIGINAL}`);
    // The options of the original are in the copy, so only what differs needs a change.
    await expect
      .poll(() =>
        dialog
          .locator('input, textarea')
          .evaluateAll((fields) =>
            fields.map((field) => (field instanceof HTMLInputElement ? field.value : '')),
          ),
      )
      .toEqual(expect.arrayContaining(['3', '4']));

    await content.fill(VARIANT);
    await dialog.getByRole('button', { name: t('QuestionForm.update') }).click();

    await expect(dialog).toBeHidden();
    await expect(page.getByText(ORIGINAL, { exact: true })).toBeVisible();
    await expect(page.getByText(VARIANT, { exact: true })).toBeVisible();
    const items = await listItems(page, bankId);
    expect(items.map((item) => item.content).toSorted()).toEqual([VARIANT, ORIGINAL].toSorted());
    const [original, variant] = [ORIGINAL, VARIANT].map((text) =>
      items.find((item) => item.content === text),
    );
    // The copy carries the explanation and the correct option of the original.
    expect(variant?.explanation).toBe(original?.explanation);
    expect(variant?.question_answers.filter((answer) => answer.is_correct)).toEqual([
      expect.objectContaining({ content: '4' }),
    ]);
  });

  test('a cancelled editor leaves the copy in the bank', async ({ page }) => {
    await signIn(page, 'teacher');
    const bankId = await seedBank(page, null);
    await page.goto(`/edu/questions/${bankId}`);

    await openRowMenu(page);
    await page.getByRole('menuitem', { name: duplicateAction }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: t('QuestionForm.edit_title') })).toBeVisible();
    await dialog.getByRole('button', { name: t('QuestionForm.cancel') }).click();

    await expect(dialog).toBeHidden();
    expect((await listItems(page, bankId)).map((item) => item.content).toSorted()).toEqual(
      [ORIGINAL, `(copy) ${ORIGINAL}`].toSorted(),
    );
  });

  test('a student who reads the bank is not offered the copy', async ({ page, tenant }) => {
    await signIn(page, 'teacher');
    const bankId = await seedBank(page, { visibility: 'group', groupIds: [tenant.ids.group] });

    await signIn(page, 'student');
    await page.goto(`/app/questions/${bankId}`);

    await openRowMenu(page);
    await expect(
      page.getByRole('menuitem', { name: t('QuestionBankDetail.menu_study') }),
    ).toBeVisible();
    await expect(page.getByRole('menuitem', { name: duplicateAction })).toHaveCount(0);
  });
});
