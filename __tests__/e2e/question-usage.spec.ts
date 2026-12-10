import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** A teacher sees where a question is used before deleting it (#1323). */

test('the editor and the delete dialog name both quizzes', async ({ page, tenant, loginAs }) => {
  const db = createTypedServiceClient();
  const owner = { organization_id: tenant.org.id, created_by: tenant.users.teacher.id };
  const bank = await db
    .from('question_banks')
    .insert({ ...owner, name: 'Usage bank' })
    .select('id')
    .single();
  const bankId = bank.data?.id ?? '';
  const question = await db
    .from('questions')
    .insert({ ...owner, bank_id: bankId, type: 'open', content: 'Used twice' })
    .select('id')
    .single();
  expect(question.error).toBeNull();
  const questionId = question.data?.id ?? '';
  const quizzes = await db
    .from('quizzes')
    .insert([
      { ...owner, name: 'Usage quiz A' },
      { ...owner, name: 'Usage quiz B' },
    ])
    .select('id');
  const links = await db.from('quiz_questions').insert(
    (quizzes.data ?? []).map((quiz) => ({
      quiz_id: quiz.id,
      question_id: questionId,
      order_index: 0,
    })),
  );
  expect(links.error).toBeNull();

  await loginAs('teacher');
  await page.goto(`/edu/questions/${bankId}`);
  const row = page.getByRole('row', { name: /Used twice/ });
  await expect(row.getByText(/2 quizzes|2 quizy/)).toBeVisible();

  await row.getByRole('button', { name: t('A11y.more_actions_question') }).click();
  await page.getByRole('menuitem', { name: t('Common.common_edit') }).click();
  const editor = page.getByRole('dialog');
  await expect(editor.getByRole('link', { name: 'Usage quiz A' })).toBeVisible();
  await expect(editor.getByRole('link', { name: 'Usage quiz B' })).toBeVisible();
  await page.keyboard.press('Escape');

  await row.getByRole('button', { name: t('A11y.more_actions_question') }).click();
  await page.getByRole('menuitem', { name: t('Common.common_delete') }).click();
  await expect(page.getByRole('dialog')).toContainText('Usage quiz A');
  await expect(page.getByRole('dialog')).toContainText('Usage quiz B');

  await page
    .getByRole('dialog')
    .getByRole('button', { name: t('Common.common_delete') })
    .click();
  await expect(row).toBeHidden();
  for (const quiz of quizzes.data ?? []) {
    const response = await page.request.get(`/api/v1/teacher/quizzes/${quiz.id}`);
    const body = await json<{ data: { quiz_questions: unknown[] } }>(response);
    expect(body.data.quiz_questions).toHaveLength(0);
  }
});
