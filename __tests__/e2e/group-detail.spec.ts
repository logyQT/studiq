import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * The dedicated group page. The seeded tenant's teacher owns the group (`G1`),
 * so `manageVia` is `group.manage` and every control renders.
 */

test('the list row opens the page and the header shows the group', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');

  await page.goto('/edu/groups');
  await expect(page).toHaveURL(/\/edu\/groups$/);

  const row = page.locator('table tbody tr').filter({ hasText: 'G1' });
  await row.getByRole('link', { name: 'G1', exact: true }).click();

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

  const groupPuts: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes(`/groups/${tenant.ids.group}`)) {
      groupPuts.push(request.url());
    }
  });

  const headerCard = page.locator('[data-slot="card"]').first();
  const editButton = page.getByRole('button', { name: 'Edit group G1' });
  const saveButton = headerCard.getByRole('button', { name: 'Save', exact: true });
  const nameInput = page.getByLabel('Name', { exact: true });

  await editButton.click();
  await expect(nameInput).toHaveValue('G1');

  // A pristine form disables Save, so type a change first: Escape must be
  // pressed with focus on the enabled Save button, not on an input.
  await nameInput.fill('G1 renamed');
  await expect(saveButton).toBeEnabled();
  await saveButton.focus();
  await expect(saveButton).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(nameInput).toHaveCount(0);
  await expect(editButton).toBeFocused();
  expect(groupPuts, 'Escape must not save the group').toEqual([]);

  await editButton.click();
  await nameInput.fill('G1 renamed');
  await page.getByLabel('Description', { exact: true }).fill('Renamed from the detail page');
  await saveButton.click();

  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Group updated' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'G1 renamed', level: 1 })).toBeVisible();
  await expect(page.locator('nav[data-slot="breadcrumb"]').getByText('G1 renamed')).toBeVisible();
  await expect(page.getByText('Renamed from the detail page')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'G1 renamed', level: 1 })).toBeVisible();
  await expect(page.getByText('Renamed from the detail page')).toBeVisible();
});
