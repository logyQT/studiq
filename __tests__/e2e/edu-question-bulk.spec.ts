import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { fixtureExplanation } from '#test/helpers/question-text';
import { createTypedServiceClient } from '#test/integration/test-utils';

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
      .getByRole('dialog')
      .getByRole('button', { name: t('Common.common_delete') })
      .click();
    await expect.poll(() => countIn(page, sourceId)).toBe(4);
  });

  test('names the quiz that uses the selected questions before a bulk delete', async ({
    page,
    tenant,
    loginAs,
  }) => {
    const db = createTypedServiceClient();
    const owner = { organization_id: tenant.org.id, created_by: tenant.users.teacher.id };
    const bank = await db
      .from('question_banks')
      .insert({ ...owner, name: 'BulkImpact' })
      .select('id')
      .single();
    const bankId = bank.data?.id ?? '';
    const questions = await db
      .from('questions')
      .insert(
        ['one', 'two'].map((name) => ({
          ...owner,
          bank_id: bankId,
          type: 'open' as const,
          content: `BulkImpact ${name}`,
        })),
      )
      .select('id');
    expect(questions.error).toBeNull();
    const quizName = `BulkQuiz${Date.now()}`;
    const quiz = await db
      .from('quizzes')
      .insert({ ...owner, name: quizName })
      .select('id')
      .single();
    const links = await db.from('quiz_questions').insert(
      (questions.data ?? []).map((question, index) => ({
        quiz_id: quiz.data?.id ?? '',
        question_id: question.id,
        order_index: index,
      })),
    );
    expect(links.error).toBeNull();

    await loginAs('teacher');
    await page.goto(`/edu/questions/${bankId}`);
    // The usage badge is what the dialog reads: wait for it before the delete is opened.
    await expect(page.locator('tbody').getByText(/1 quiz/)).toHaveCount(2);

    await selectRows(page, 2);
    await page.getByRole('button', { name: t('Common.common_delete') }).click();
    await expect(page.getByRole('dialog')).toContainText(quizName);
  });

  test('clears the selection when the page or the search changes', async ({ page }) => {
    await signIn(page, 'teacher');
    // 26 rows: two pages at the screen's page size of 25.
    const bankId = await seedBank(page, 'BulkReset', 26);
    await page.goto(`/edu/questions/${bankId}`);

    const bulkBar = page.getByRole('button', { name: t('QuestionBankDetail.bulk_topics') });
    const boxes = page.getByRole('checkbox', { name: /^Select the question|^Zaznacz pytanie/ });

    await boxes.first().check();
    await expect(bulkBar).toBeVisible();
    await page.getByRole('button', { name: t('QuestionBankDetail.select_all') }).click();
    await expect(
      page.locator('tbody').getByRole('checkbox', { checked: true }),
      '"select all" covers the rows of this page',
    ).toHaveCount(25);

    await page.getByRole('button', { name: t('QuestionBankDetail.next_page') }).click();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(bulkBar, 'a selection belongs to the page that showed it').toBeHidden();

    await boxes.first().check();
    await expect(bulkBar).toBeVisible();

    await page
      .getByPlaceholder(t('QuestionBankDetail.search_placeholder'))
      .fill('BulkReset question 1');
    await expect(bulkBar, 'a selection belongs to the search that showed it').toBeHidden();
  });

  test('shows no selection column in a read-only bank', async ({ page, tenant }) => {
    await signIn(page, 'student');
    // The seeded Bank A belongs to the teacher and is shared with the student's group: readable,
    // not editable, so the row authoring actions are absent and a selection has nothing to act on.
    await page.goto(`/app/questions/${tenant.ids.bank}`);
    await expect(
      page.getByRole('note').filter({ hasText: t('QuestionBankDetail.read_only_notice') }),
    ).toBeVisible();
    await expect(page.locator('tbody tr')).toHaveCount(5);
    await expect(
      page.getByRole('checkbox'),
      'a bank the caller cannot edit offers no selection',
    ).toHaveCount(0);
  });
});
