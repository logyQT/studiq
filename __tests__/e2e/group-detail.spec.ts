import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * The dedicated group page. The seeded tenant's teacher owns the group (`G1`),
 * so `manageVia` is `group.manage` and every control renders; the seeded student
 * is the group's only other member, and the roster's role control changes them.
 *
 * The add/remove flow and the 390 px checks live in the QA case (EDU-GRP-06):
 * the e2e tenant has no spare org member to add.
 */

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

test('the list row opens the page and the header shows the group', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');

  await page.goto('/edu/groups');
  await expect(page).toHaveURL(/\/edu\/groups$/);

  const row = page.locator('table tbody tr').filter({ hasText: 'G1' });
  await row.getByRole('link', { name: 'Open group G1' }).click();

  await expect(page).toHaveURL(new RegExp(`/edu/groups/${tenant.ids.group}$`));
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  // Two members (the teacher and the student), one of them a teacher.
  await expect(page.getByText('2 members', { exact: true })).toBeVisible();
  await expect(page.getByText('1 teacher', { exact: true })).toBeVisible();

  // The sidebar entry stays the active one on the detail route.
  await expect(page.locator('[data-nav-id="edu.groups"][data-active="true"]')).toHaveCount(1);
});

test('inline edit renames the group and a reload keeps it', async ({ page, tenant, loginAs }) => {
  await loginAs('teacher');
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Edit group G1' }).click();
  const nameInput = page.getByLabel('Name', { exact: true });
  await expect(nameInput).toHaveValue('G1');
  await nameInput.fill('G1 renamed');
  await page.getByLabel('Description', { exact: true }).fill('Renamed from the detail page');
  await page
    .locator('[data-slot="card"]')
    .first()
    .getByRole('button', { name: 'Save', exact: true })
    .click();

  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Group updated' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'G1 renamed', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'breadcrumb' }).getByText('G1 renamed'),
  ).toBeVisible();
  await expect(page.getByText('Renamed from the detail page')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'G1 renamed', level: 1 })).toBeVisible();
  await expect(page.getByText('Renamed from the detail page')).toBeVisible();
});

test('the roster saves one member role and a reload keeps it', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  const rosterCard = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText('Members', { exact: true }) });
  const studentLabel = `student (${tenant.users.student.email})`;
  const roleSelect = rosterCard.getByRole('combobox', { name: `${studentLabel}: Group roles` });
  await expect(roleSelect).toHaveText('Member');

  await roleSelect.click();
  await page.getByRole('option', { name: 'Teacher' }).click();
  await rosterCard.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Group members updated' }),
  ).toBeVisible();
  await expect(roleSelect).toHaveText('Teacher');

  await page.reload();
  await expect(page.getByRole('combobox', { name: `${studentLabel}: Group roles` })).toHaveText(
    'Teacher',
  );
});

test('an unknown group id renders the not-found state', async ({ page, loginAs }) => {
  await loginAs('teacher');
  await page.goto(`/edu/groups/${UNKNOWN_ID}`);

  await expect(page.getByRole('heading', { name: 'Group not found' })).toBeVisible();
  const back = page.getByRole('link', { name: 'Back to groups' });
  await expect(back).toHaveAttribute('href', '/edu/groups');
  await back.click();
  await expect(page).toHaveURL(/\/edu\/groups$/);
});
