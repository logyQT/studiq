import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** A teacher copies a quiz and edits the copy; the original stays (#1321). */

async function readQuiz(page: Page, id: string) {
  const response = await page.request.get(`/api/v1/teacher/quizzes/${id}`);
  expect(response.ok(), await response.text()).toBe(true);
  return (await json<{ data: { name: string; quiz_questions: unknown[] } }>(response)).data;
}

test('duplicates a quiz from the list and edits only the copy', async ({ page, tenant }) => {
  // The saved-quiz library is the paid `quiz.templates` surface.
  const { error } = await createTypedServiceClient().rpc('change_org_plan', {
    p_org_id: tenant.org.id,
    p_plan: 'hub',
  });
  expect(error).toBeNull();
  await signIn(page, 'teacher');
  const original = await readQuiz(page, tenant.ids.quiz);
  const count = original.quiz_questions.length;
  expect(count).toBe(5);

  await page.goto('/edu/quizzes');
  const label = t('QuizDuplicate.action_named').source.replaceAll('\\{name\\}', original.name);
  await page.getByRole('button', { name: new RegExp(label) }).click();

  await page.waitForURL(/\/edu\/quizzes\/[^/]+\/edit$/);
  const copyId = new URL(page.url()).pathname.split('/')[3] ?? '';
  expect(copyId).not.toBe(tenant.ids.quiz);
  await expect(page.locator('#name')).toHaveValue(new RegExp(`\\((copy|kopia)\\)$`));

  const rows = page.locator('div.rounded-lg.border.p-3').filter({ hasText: /^\s*\d+\./ });
  await expect(rows).toHaveCount(count);
  await rows.first().locator('button').last().click();
  await page.getByRole('button', { name: t('EduQuizEditPage.save'), exact: true }).click();
  await expect
    .poll(async () => (await readQuiz(page, copyId)).quiz_questions.length)
    .toBe(count - 1);
  expect(await readQuiz(page, tenant.ids.quiz)).toEqual(original);

  const assignment = await page.request.post(`/api/v1/teacher/quizzes/${copyId}/create-assignment`);
  expect(assignment.status(), await assignment.text()).toBe(201);
  expect((await json<{ data: { quiz_id: string } }>(assignment)).data.quiz_id).toBe(copyId);

  // From the builder header: the editor must show the new quiz, not keep the previous one.
  await page.goto(`/edu/quizzes/${copyId}/edit`);
  const duplicate = page.getByRole('button', { name: /^(Duplicate quiz|Duplikuj quiz) / });
  // An unsaved edit blocks the copy. The button keeps the focus and says why.
  const name = await page.locator('#name').inputValue();
  await page.locator('#name').fill(`${name} x`);
  await expect(duplicate).toHaveAttribute('aria-disabled', 'true');
  await duplicate.focus();
  await expect(duplicate).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText(t('QuizDuplicate.unsaved'));
  let copies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/copy')) copies += 1;
  });
  await duplicate.press('Enter');
  await page.locator('#name').fill(name);
  await page.getByRole('button', { name: t('EduQuizEditPage.save'), exact: true }).click();
  await expect(duplicate).not.toHaveAttribute('aria-disabled');
  expect(copies).toBe(0);
  await duplicate.click();
  await page.waitForURL((url) => !url.pathname.includes(copyId) && url.pathname.endsWith('/edit'));
  await expect(page.locator('#name')).toHaveValue(/\((copy|kopia)\) \((copy|kopia)\)$/);
});
