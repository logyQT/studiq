import { expect, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { asJson } from '#test/helpers/json';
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
  // switcher to render the active org, so no later redirect interrupts the page.
  await page.waitForURL(/\/manage\/?$/, { timeout: 15_000 });
  await expect(page.getByRole('button', { name: /WSB Merito/ })).toBeVisible();

  const rolesLoaded = page.waitForResponse(
    (res) => res.url().includes('/api/v1/organization/roles') && res.ok(),
    { timeout: 10_000 },
  );
  await page.goto('/manage/invites');

  await page.waitForURL(/\/manage\/invites$/);
  await expect(page.locator('#email-0')).toBeVisible();
  await rolesLoaded;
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

      // Row is anchored by a test id, not by DOM nesting depth.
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
});
