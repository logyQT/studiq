import { expect, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** "Reset progress" makes the caller's cards new again and nothing else (#1345). */

test('a reset removes only my schedule and keeps my answers', async ({ page, tenant, loginAs }) => {
  const db = createTypedServiceClient();
  const student = tenant.users.student.id;
  const teacher = tenant.users.teacher.id;
  const deck = await db
    .from('flashcard_decks')
    .insert({ name: 'Reset deck', organization_id: tenant.org.id, created_by: student })
    .select('id')
    .single();
  const deckId = deck.data?.id ?? '';
  const card = await db
    .from('flashcards')
    .insert({
      deck_id: deckId,
      organization_id: tenant.org.id,
      created_by: student,
      front: 'front',
      back: 'back',
    })
    .select('id')
    .single();
  const cardId = card.data?.id ?? '';
  const states = await db.from('flashcard_review_state').insert(
    [student, teacher].map((userId) => ({
      user_id: userId,
      flashcard_id: cardId,
      interval_days: 90,
    })),
  );
  expect(states.error).toBeNull();
  const answer = await db
    .from('flashcard_practice')
    .insert({ user_id: student, flashcard_id: cardId, was_correct: true });
  expect(answer.error).toBeNull();
  const second = await db
    .from('flashcards')
    .insert({
      deck_id: deckId,
      organization_id: tenant.org.id,
      created_by: student,
      front: 'other front',
      back: 'other back',
    })
    .select('id')
    .single();
  const manualId = second.data?.id ?? '';
  const suspended = await db.from('suspended_cards').insert([
    { user_id: student, flashcard_id: cardId, reason: 'leech' },
    { user_id: student, flashcard_id: manualId, reason: 'manual' },
  ]);
  expect(suspended.error).toBeNull();

  await loginAs('student');
  await page.goto(`/app/flashcards/${deckId}`);
  await page.getByRole('button', { name: t('A11y.more_actions_deck') }).click();
  await page.getByRole('menuitem', { name: t('DeckProgressReset.action') }).click();
  await page.getByRole('button', { name: t('DeckProgressReset.confirm'), exact: true }).click();
  await expect(page.getByText(t('DeckProgressReset.done'))).toBeVisible();

  const left = await db.from('flashcard_review_state').select('user_id').eq('flashcard_id', cardId);
  expect(left.data).toEqual([{ user_id: teacher }]);
  const log = await db.from('flashcard_practice').select('id').eq('flashcard_id', cardId);
  expect(log.data).toHaveLength(1);
  const stillSuspended = await db
    .from('suspended_cards')
    .select('flashcard_id')
    .eq('user_id', student)
    .in('flashcard_id', [cardId, manualId]);
  expect(stillSuspended.data).toEqual([{ flashcard_id: manualId }]);
});
