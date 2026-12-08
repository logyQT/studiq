import type { Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** A teacher copies a quiz from the shared action menu and edits only the copy (#1321, #1843). */

async function readQuiz(page: Page, id: string) {
  const response = await page.request.get(`/api/v1/teacher/quizzes/${id}`);
  expect(response.ok(), await response.text()).toBe(true);
  return (await json<{ data: { name: string; quiz_questions: unknown[] } }>(response)).data;
}

/** Opens the row or header menu by its accessible name, "More actions: {name}". */
async function openQuizMenu(page: Page, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const label = t('A11y.more_actions_for').source.replaceAll('\\{name\\}', escaped);
  await page.getByRole('button', { name: new RegExp(`^${label}$`, 'i') }).click();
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
  await openQuizMenu(page, original.name);
  await page.getByRole('menuitem', { name: t('QuizDuplicate.action') }).click();

  // The copy asks first; the dialog names the quiz and the action.
  const confirm = page.getByRole('dialog');
  await expect(confirm).toContainText(t('QuizDuplicate.confirm_title'));
  await expect(confirm).toContainText(original.name);
  await confirm.getByRole('button', { name: t('QuizDuplicate.confirm_action') }).click();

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
  // An unsaved edit blocks the copy. The item keeps focus and says why (#1843).
  const name = await page.locator('#name').inputValue();
  await page.locator('#name').fill(`${name} x`);
  await openQuizMenu(page, `${name} x`);
  const duplicate = page.getByRole('menuitem', { name: t('QuizDuplicate.action') });
  await expect(duplicate).toHaveAttribute('aria-disabled', 'true');
  await duplicate.focus();
  await expect(duplicate).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText(t('QuizDuplicate.unsaved'));
  let copies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/copy')) copies += 1;
  });
  await duplicate.press('Enter');
  expect(copies).toBe(0);
  // The blocked item ignores the action and leaves the menu, and the reason, open.
  await expect(duplicate).toBeVisible();
  await page.keyboard.press('Escape');

  await page.locator('#name').fill(name);
  await page.getByRole('button', { name: t('EduQuizEditPage.save'), exact: true }).click();
  await expect(page.getByText(t('EduQuizEditPage.unsaved'))).toBeHidden();

  await openQuizMenu(page, name);
  const available = page.getByRole('menuitem', { name: t('QuizDuplicate.action') });
  await expect(available).not.toHaveAttribute('aria-disabled');
  await available.click();
  const secondConfirm = page.getByRole('dialog');
  await secondConfirm.getByRole('button', { name: t('QuizDuplicate.confirm_action') }).click();
  await page.waitForURL((url) => !url.pathname.includes(copyId) && url.pathname.endsWith('/edit'));
  await expect(page.locator('#name')).toHaveValue(/\((copy|kopia)\) \((copy|kopia)\)$/);
});
