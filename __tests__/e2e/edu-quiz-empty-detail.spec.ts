import { expect, test } from '#test/e2e/fixtures/tenant';
import { t, tWithName } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** A saved quiz with no questions is a quiz, not a missing page (#1948). */

test('an empty quiz opens, and only an unknown id says not found', async ({
  page,
  tenant,
  loginAs,
}) => {
  const quiz = await createTypedServiceClient()
    .from('quizzes')
    .insert({
      organization_id: tenant.org.id,
      created_by: tenant.users.teacher.id,
      name: 'Empty quiz',
    })
    .select('id')
    .single();
  expect(quiz.error).toBeNull();

  await loginAs('teacher');
  await page.goto(`/edu/quizzes/${quiz.data?.id}`);
  await expect(page.getByRole('heading', { name: 'Empty quiz' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: t('EduQuizDetailPage.no_questions_title') }),
  ).toBeVisible();
  await expect(page.getByText(t('EntityNotFound.quiz_not_found'))).toHaveCount(0);
  // The back control names where it goes, so "edit" is only the control that edits (#1949).
  await expect(
    page.getByRole('link', { name: t('EduQuizDetailPage.back_to_quizzes') }),
  ).toHaveAttribute('href', '/edu/quizzes');
  // This plan locks the editor: the menu still offers Print, but not Edit or Delete.
  await page
    .getByRole('button', { name: tWithName('A11y.more_actions_for', 'Empty quiz') })
    .click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: t('EduQuizDetailPage.print') })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: t('EduQuizDetailPage.edit') })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: t('EduQuizDetailPage.delete') })).toHaveCount(0);

  await page.goto(`/edu/quizzes/${crypto.randomUUID()}`);
  await expect(
    page.getByRole('heading', { name: t('EntityNotFound.quiz_not_found') }),
  ).toBeVisible();
});
