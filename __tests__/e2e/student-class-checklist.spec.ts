import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** A member of a class gets the class steps, not the self-study ones (#1332). */

test('a class student sees the class steps and ticks them', async ({ page, tenant, loginAs }) => {
  const db = createTypedServiceClient();
  const { data: deck, error } = await db
    .from('flashcard_decks')
    .insert({
      name: 'Class deck',
      organization_id: tenant.org.id,
      created_by: tenant.users.teacher.id,
      visibility: 'group',
    })
    .select('id')
    .single();
  expect(error).toBeNull();
  const deckId = deck?.id ?? '';
  const shared = await db
    .from('deck_groups')
    .insert({ deck_id: deckId, group_id: tenant.ids.group });
  expect(shared.error).toBeNull();

  await loginAs('student');
  await page.goto('/app');

  const step = (key: string) => page.getByRole('link', { name: t(`NextSteps.steps.${key}`) });
  await expect(step('first_review')).toBeVisible();
  await expect(step('bring_material')).toBeVisible();
  await expect(step('take_quiz')).toHaveCount(0);
  await expect(step('join_class')).toHaveCount(0);
  await expect(step('create_deck')).toContainText(t('NextSteps.optional'));

  // The deck step opens the list filtered to the class, and opening the deck ticks it.
  await step('open_class_deck').click();
  await expect(page).toHaveURL(/\/app\/flashcards$/);
  await page.goto(`/app/flashcards/${deckId}`);
  await expect
    .poll(() => page.evaluate(() => JSON.stringify(localStorage)))
    .toContain('app_onboarding_shared_deck');

  await page.goto('/app');
  await expect(step('open_class_deck').locator('span.line-through')).toBeVisible();
});
