import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';

/**
 * Bulk actions on the questions of a bank (#1333): the teacher selects rows, sets a topic on all
 * of them, copies some to another bank and deletes others.
 */

async function postJson<T>(page: Page, url: string, data: unknown): Promise<T> {
  const response = await page.request.post(url, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await json<{ data: T }>(response)).data;
}

/** A bank with `count` choice questions, made through the API as the signed-in teacher. */
async function seedBank(page: Page, name: string, count: number) {
  const bank = await postJson<{ id: string }>(page, '/api/v1/questions/banks', { name });
  for (let i = 0; i < count; i += 1) {
    await postJson(page, '/api/v1/questions', {
      bankId: bank.id,
      type: 'mcq',
      content: `${name} question ${i + 1}`,
      explanation: fixtureExplanation(`e2e-bulk-${i}`),
      answers: [
        { content: '3', isCorrect: false, orderIndex: 0 },
        { content: '4', isCorrect: true, orderIndex: 1 },
      ],
    });
  }
  return bank.id;
}

async function countIn(page: Page, bankId: string) {
  const response = await page.request.get(`/api/v1/questions?bankId=${bankId}`);
  expect(response.ok()).toBe(true);
  return (await json<{ data: unknown[] }>(response)).data.length;
}

async function selectRows(page: Page, count: number) {
  const boxes = page.getByRole('checkbox', { name: /^Select the question|^Zaznacz pytanie/ });
  for (let i = 0; i < count; i += 1) await boxes.nth(i).check();
}

test.describe('bulk actions on questions', () => {
  test('sets a topic on five questions, copies two to another bank and deletes one', async ({
    page,
  }) => {
    await signIn(page, 'teacher');
    const sourceId = await seedBank(page, 'BulkSource', 5);
    const targetName = `BulkTarget${Date.now()}`;
    const targetId = await seedBank(page, targetName, 0);
    const topicName = `BulkTopic${Date.now()}`;
    await postJson(page, '/api/v1/topics', { name: topicName });
    await page.goto(`/edu/questions/${sourceId}`);

    await selectRows(page, 5);
    await page.getByRole('button', { name: t('QuestionBankDetail.bulk_topics') }).click();
    await page.getByRole('dialog').getByText(topicName).click();
    await page.getByRole('button', { name: t('QuestionBankDetail.bulk_apply') }).click();
    await expect(page.getByText(topicName)).toHaveCount(5);

    await selectRows(page, 2);
    await page.getByRole('button', { name: t('QuestionBankDetail.bulk_copy') }).click();
    await page.getByRole('dialog').getByText(targetName).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: t('QuestionBankDetail.bulk_copy') })
      .click();
    await expect.poll(() => countIn(page, targetId)).toBe(2);
    expect(await countIn(page, sourceId)).toBe(5);

    await selectRows(page, 1);
    await page.getByRole('button', { name: t('Common.common_delete') }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: t('Common.common_delete') })
      .click();
    await expect.poll(() => countIn(page, sourceId)).toBe(4);
  });
});
