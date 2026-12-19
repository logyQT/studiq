import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { asJson, json } from '#test/helpers/json';
import { firstRecorded, recordedAt } from '#test/mocks/recorded';

const PASSWORD = 'pass';
const BULK_INVITES_URL = '/api/v1/organization/invites/bulk';

async function loginAndOpenInvites(page: import('@playwright/test').Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();

  // A fresh session has no active-org cookie yet, so useOrgs() auto-selects the
  // first membership and pushes /manage. Wait for that arrival *and* for the
  // switcher to render the active org — that only happens after the org switch
  // POST resolved and the orgs query refetched, so no later redirect can
  // interrupt the navigation below. Navigating straight to `?next=/manage/invites`
  // is not deterministic here: that push races the auto-select redirect.
  // The landing chain (document → /dashboard → orgs/permissions → area) outlives
  // Playwright's 6 s default.
  await page.waitForURL(/\/manage\/?$/, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: /WSB Merito/ })).toBeVisible();

  // Registered right before the navigation that triggers it: the login above is
  // the flow's slow part, and a response wait spanning it would be a per-action
  // budget in name only. The wait covers the page mount plus one API round trip,
  // so it gets a request budget rather than the 3 s action budget.
  const rolesLoaded = page.waitForResponse(
    (res) => res.url().includes('/api/v1/organization/roles') && res.ok(),
    { timeout: 10_000 },
  );
  await page.goto('/manage/invites');

  // Deterministic arrival: URL + form ready, then the role options.
  await page.waitForURL(/\/manage\/invites$/);
  await expect(page.locator('#email-0')).toBeVisible();
  await rolesLoaded;
}

async function getMemberRoleId(page: import('@playwright/test').Page) {
  const res = await page.request.get('/api/v1/organization/roles');
  const body = await json<{ data: { id: string; name: string }[] }>(res);
  const member = body.data.find((r) => r.name === 'member');
  expect(member).toBeDefined();
  return member!.id;
}

test.describe('Manage invitations — role defaults (#241)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAndOpenInvites(page);
  });

  test('a newly added row starts without a role and cannot be sent as-is', async ({ page }) => {
    const roleLabel = t('ManageInvitationsPage.role_label');

    // The freshly loaded row is already correct.
    await expect(page.locator('#role-0')).toHaveText(roleLabel);

    let bulkRequests = 0;
    page.on('request', (req) => {
      if (req.url().includes(BULK_INVITES_URL)) bulkRequests += 1;
    });

    await page.getByRole('button', { name: t('ManageInvitationsPage.add_member') }).click();

    // Regression: the added row used to be pre-filled with the first role (admin).
    await expect(page.locator('#role-1')).toHaveText(roleLabel);

    await page.locator('#email-1').fill('qa-admin-default@example.com');

    // MGR-INV-02: an e-mail without a role used to be dropped silently and the
    // remaining rows were reported as a clean success. Now the row is named
    // inline and the send is blocked.
    await expect(page.locator('#row-error-1')).toHaveText(
      /Wiersz 2: wybierz rolę\.|Row 2: choose a role\./i,
    );
    await expect(page.locator('#role-1')).toHaveAttribute('aria-invalid', 'true');

    const sendButton = page.getByRole('button', {
      name: t('ManageInvitationsPage.send_invitations'),
    });
    await expect(sendButton).toBeDisabled();

    // Even a forced click must not reach the API while the batch is incomplete.
    await sendButton.click({ force: true });
    expect(bulkRequests).toBe(0);
  });

  test('an all-blank form still reports no_invites instead of a row error', async ({ page }) => {
    let bulkRequests = 0;
    page.on('request', (req) => {
      if (req.url().includes(BULK_INVITES_URL)) bulkRequests += 1;
    });

    await expect(page.locator('#row-error-0')).toHaveCount(0);

    const sendButton = page.getByRole('button', {
      name: t('ManageInvitationsPage.send_invitations'),
    });
    await expect(sendButton).toBeEnabled();
    await sendButton.click();

    await expect(page.getByText(t('ManageInvitationsPage.no_invites'))).toBeVisible();
    expect(bulkRequests).toBe(0);
  });

  test('the form reset after a successful send starts without a role', async ({ page }) => {
    const roleLabel = t('ManageInvitationsPage.role_label');
    const memberRoleId = await getMemberRoleId(page);

    const postedBodies: {
      invitations: { email: string; targetOrgRoleId: string; targetAccountType: string }[];
    }[] = [];
    await page.route(`**${BULK_INVITES_URL}`, async (route) => {
      postedBodies.push(
        asJson<{
          invitations: { email: string; targetOrgRoleId: string; targetAccountType: string }[];
        }>(route.request().postDataJSON()),
      );
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          statusCode: 200,
          data: { results: [{ email: 'qa-role-reset@example.com', success: true }] },
        }),
      });
    });

    await page.locator('#email-0').fill('qa-role-reset@example.com');
    await page.locator('#role-0').click();
    await page.getByRole('option', { name: 'Student', exact: true }).click();

    // Await the intercepted POST before asserting the reset state, so the
    // assertion can't race the request.
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(BULK_INVITES_URL) && res.request().method() === 'POST',
      ),
      page.getByRole('button', { name: t('ManageInvitationsPage.send_invitations') }).click(),
    ]);

    await expect(page.getByText(/Wysłano 1 zaproszeń|Sent 1 invitation/i)).toBeVisible();

    expect(postedBodies).toHaveLength(1);
    // The payload also carries the sender's locale; assert only this test's fields.
    expect(firstRecorded(postedBodies).invitations).toHaveLength(1);
    expect(firstRecorded(firstRecorded(postedBodies).invitations)).toMatchObject({
      email: 'qa-role-reset@example.com',
      targetOrgRoleId: memberRoleId,
      targetAccountType: 'student',
    });

    // Regression: the reset row used to be re-seeded with the first role (admin).
    await expect(page.locator('#email-0')).toHaveValue('');
    await expect(page.locator('#role-0')).toHaveText(roleLabel);
  });

  // MGR-INV-02: „Wyniki” used to render unattributed status badges, so a manager
  // could not tell which entered address a result belonged to.
  test('every „Wyniki” row names the e-mail it belongs to', async ({ page }) => {
    const emails = ['qa-results-a@example.com', 'qa-results-b@example.com'];

    await page.route(`**${BULK_INVITES_URL}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          statusCode: 200,
          data: {
            results: emails.map((email, index) => ({
              email,
              success: true,
              data: {
                success: true,
                invitationId: `inv-${index}`,
                inviteLink: `http://localhost:3000/join?token=token-${index}`,
                inviteCode: `code-${index}`,
              },
            })),
          },
        }),
      });
    });

    for (const [index, email] of emails.entries()) {
      if (index > 0) {
        await page.getByRole('button', { name: t('ManageInvitationsPage.add_member') }).click();
      }
      await page.locator(`#email-${index}`).fill(email);
      await page.locator(`#role-${index}`).click();
      await page.getByRole('option', { name: 'Student', exact: true }).click();
    }

    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(BULK_INVITES_URL) && res.request().method() === 'POST',
      ),
      page.getByRole('button', { name: t('ManageInvitationsPage.send_invitations') }).click(),
    ]);

    // Each address is rendered once and its own row carries the status/actions.
    for (const [index, email] of emails.entries()) {
      const emailCell = page.getByText(email, { exact: true });
      await expect(emailCell).toHaveCount(1);

      // Row is anchored by a test id, not by DOM nesting depth, so wrapping the
      // e-mail + code in a sub-div cannot silently break this guard again.
      const row = page.getByTestId('invite-result-row').filter({ hasText: email });
      await expect(row).toHaveCount(1);

      await expect(row).toContainText(t('ManageInvitationsPage.success'));
      await expect(row).toContainText(`code-${index}`);
      await expect(
        row.getByRole('button', { name: t('ManageInvitationsPage.copy_code') }),
      ).toBeVisible();
      await expect(
        row.getByRole('button', { name: t('ManageInvitationsPage.copy_link') }),
      ).toBeVisible();
    }

    // Rows keep the submitted order, so address ↔ result is unambiguous.
    const firstEmail = await page.getByText(firstRecorded(emails), { exact: true }).boundingBox();
    const secondEmail = await page
      .getByText(recordedAt(emails, 1, 'the second address'), { exact: true })
      .boundingBox();
    expect(firstEmail!.y).toBeLessThan(secondEmail!.y);
  });

  test('a role choice defaults the account type and the inviter can override it', async ({
    page,
  }) => {
    const posted: { targetAccountType: string }[] = [];
    await page.route(`**${BULK_INVITES_URL}`, async (route) => {
      const body = asJson<{ invitations: { targetAccountType: string }[] }>(
        route.request().postDataJSON(),
      );
      posted.push(...body.invitations);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          statusCode: 200,
          data: { results: [{ email: 'qa-account-type@example.com', success: true }] },
        }),
      });
    });

    await page.locator('#email-0').fill('qa-account-type@example.com');
    await page.locator('#role-0').click();
    await page.getByRole('option', { name: 'Teacher', exact: true }).click();

    // The default follows the target role, and the inviter can change it.
    await expect(page.locator('#account-type-0')).toHaveText(
      t('ManageInvitationsPage.account_type_educator'),
    );
    await page.locator('#account-type-0').click();
    await page
      .getByRole('option', { name: t('ManageInvitationsPage.account_type_manager') })
      .click();
    await expect(page.locator('#account-type-0')).toHaveText(
      t('ManageInvitationsPage.account_type_manager'),
    );

    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(BULK_INVITES_URL) && res.request().method() === 'POST',
      ),
      page.getByRole('button', { name: t('ManageInvitationsPage.send_invitations') }).click(),
    ]);

    expect(posted).toEqual([expect.objectContaining({ targetAccountType: 'manager' })]);
  });
});

test.describe('custom roles require an account type on /manage/invites', () => {
  test('a custom role shows the required inline error and blocks the send until a type is chosen', async ({
    page,
  }) => {
    await page.route('**/api/v1/organization/roles', async (route) => {
      const response = await route.fetch();
      const body = asJson<{
        data: Array<{ id: string; name: string; displayName?: string }>;
      }>(await response.json());
      body.data.push({ id: 'custom-assistant-role', name: 'assistant', displayName: 'Assistant' });
      await route.fulfill({ response, json: body });
    });

    await loginAndOpenInvites(page);
    let bulkRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes(BULK_INVITES_URL)) bulkRequests += 1;
    });

    await page.locator('#email-0').fill('qa-custom-role@example.com');
    await page.locator('#role-0').click();
    await page.getByRole('option', { name: 'Assistant', exact: true }).click();

    await expect(page.locator('#account-type-0')).toHaveText(
      t('ManageInvitationsPage.account_type_label'),
    );
    await expect(page.locator('#account-type-0')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#row-error-0')).toHaveText(
      /Row 1: choose an account type\.|Wiersz 1: wybierz typ konta\./i,
    );
    const send = page.getByRole('button', { name: t('ManageInvitationsPage.send_invitations') });
    await expect(send).toBeDisabled();
    await send.click({ force: true });
    expect(bulkRequests).toBe(0);

    await page.locator('#account-type-0').click();
    await page
      .getByRole('option', { name: t('ManageInvitationsPage.account_type_educator') })
      .click();
    await expect(page.locator('#row-error-0')).toHaveCount(0);
    await expect(send).toBeEnabled();
  });

  test('a pending role edit refuses a custom role inline instead of leaving the pair inconsistent', async ({
    page,
  }) => {
    const pending = {
      id: 'invite-pending-1',
      email: 'qa-pending-custom@example.com',
      targetOrgRoleId: 'role-member',
      orgRoleName: 'member',
      isAccepted: false,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      renewableAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    await page.route('**/api/v1/organization/roles', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            { id: 'role-member', name: 'member', displayName: 'Student' },
            { id: 'role-teacher', name: 'teacher', displayName: 'Teacher' },
            { id: 'role-admin', name: 'admin', displayName: 'Admin' },
            { id: 'custom-assistant-role', name: 'assistant', displayName: 'Assistant' },
          ],
        }),
      });
    });
    await page.route(/\/api\/v1\/organization\/invites\?isAccepted=/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [pending] }),
      });
    });
    let updateBody: unknown = null;
    await page.route('**/api/v1/organization/invites/invite-pending-1', async (route) => {
      updateBody = route.request().postDataJSON();
      await route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'UNPROCESSABLE_ENTITY' }),
      });
    });

    await loginAndOpenInvites(page);
    const row = page.locator('table tbody tr').filter({ hasText: pending.email });
    await expect(row).toHaveCount(1);
    await row.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Assistant', exact: true }).click();

    await expect(row.getByRole('alert')).toHaveText(
      t('ManageInvitationsPage.role_edit_needs_account_type'),
    );
    expect(updateBody).toEqual({ targetOrgRoleId: 'custom-assistant-role' });
    // The refused row keeps its previous role; no inconsistent pair is shown.
    await expect(row.getByRole('combobox')).toHaveText('Student');
  });
});
