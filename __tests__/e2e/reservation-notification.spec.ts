import { expect, test } from '#test/e2e/fixtures/tenant';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The owner opens the notification and lands on the bank (#1329). */
test('the reservation notification leads to the bank', async ({ page, tenant, loginAs }) => {
  const db = createTypedServiceClient();
  const bank = await db
    .from('question_banks')
    .insert({
      name: 'Biologia',
      organization_id: tenant.org.id,
      created_by: tenant.users.teacher.id,
    })
    .select('id')
    .single();
  const bankId = bank.data?.id ?? '';
  const inserted = await db.from('notifications').insert({
    user_id: tenant.users.teacher.id,
    organization_id: tenant.org.id,
    type: 'bank_items_reserved',
    payload: {
      title: 'Sprawdzian: komórka',
      publisherName: 'Jan Kowalski',
      count: 15,
      bankId,
      bankNames: ['Biologia'],
      groupNames: ['8B'],
      opensAt: '2026-11-20T08:00:00Z',
      closesAt: '2026-11-20T08:45:00Z',
      sealOrgWide: false,
    },
  });
  expect(inserted.error).toBeNull();

  await loginAs('teacher');
  await page.goto('/edu');
  await page.getByRole('button', { name: /^(Notifications|Powiadomienia)/ }).click();
  await page.getByRole('button', { name: /Jan Kowalski.*15.*Sprawdzian: komórka.*8B/ }).click();

  await expect(page).toHaveURL(new RegExp(`/edu/questions/${bankId}`));
  await expect(page.getByRole('heading', { name: 'Biologia' })).toBeVisible();
});
