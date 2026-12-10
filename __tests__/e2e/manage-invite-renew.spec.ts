import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** An expired invitation works again after a renewal, with the link that was shared (#1322). */

async function signIn(page: Page, email: string, password: string) {
  const response = await page.request.post('/api/v1/auth/login', { data: { email, password } });
  expect(response.ok(), await response.text()).toBe(true);
}

test('a manager renews an expired invitation and the old link works', async ({ page, browser }) => {
  const db = createTypedServiceClient();
  const email = `renew_${Date.now()}@example.com`;
  const password = 'RenewPass1!';
  const invitee = await db.auth.admin.createUser({ email, password, email_confirm: true });
  expect(invitee.error).toBeNull();
  const manager = await db.from('profiles').select('id').eq('email', 'manager@dev.local').single();
  const role = await db
    .from('org_roles')
    .select('id, organization_id, organizations!inner(name)')
    .eq('name', 'member')
    .eq('organizations.name', 'WSB Merito')
    .single();
  const invite = await db
    .from('invitations')
    .insert({
      email,
      organization_id: role.data?.organization_id ?? '',
      target_org_role_id: role.data?.id ?? '',
      inviter_id: manager.data?.id ?? '',
      expires_at: new Date(Date.now() - 86_400_000).toISOString(),
    })
    .select('token')
    .single();
  const token = invite.data?.token;
  const preview = `/api/v1/organization/invites?token=${token}`;
  expect((await page.request.get(preview)).status()).toBe(410);

  await signIn(page, 'manager@dev.local', 'pass');
  await page.context().addCookies([
    {
      name: 'active_org_id',
      value: role.data?.organization_id ?? '',
      url: test.info().project.use.baseURL,
    },
  ]);
  await page.goto('/manage/invites');
  const row = page.getByRole('row', { name: new RegExp(email) });
  await row.getByRole('button', { name: t('InvitationRenewal.action') }).click();
  await expect(row.getByText(t('ManageInvitationsPage.status_expired'))).toBeHidden();
  // The renewal just sent the mail: another one is refused for 10 minutes, and the control says so.
  await expect(row.getByRole('button', { name: t('InvitationRenewal.action') })).toBeDisabled();

  const guest = await (await browser.newContext()).newPage();
  await signIn(guest, email, password);
  const accepted = await guest.request.post('/api/v1/organization/invites/accept', {
    data: { token },
  });
  expect(accepted.status(), await accepted.text()).toBe(200);
});
