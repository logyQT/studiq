import { expect, test } from '#test/e2e/fixtures/tenant';

/**
 * The dedicated group page. The seeded tenant's teacher owns the group (`G1`),
 * so `manageVia` is `group.manage` and every control renders. The student is the
 * group's other member and the spare account is an org member outside the group,
 * so the add dialog has someone to offer. The 390 px checks, the inherited
 * default role and the read-only 403 live in the QA case (EDU-GRP-06).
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
  const membersHeading = rosterCard.getByRole('heading', { name: 'Members', level: 2 });

  // Cancel resets the draft and moves focus to the heading: both footer buttons
  // disable themselves, so the focused control cannot keep focus.
  await roleSelect.click();
  await page.getByRole('option', { name: 'Teacher' }).click();
  await rosterCard.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(membersHeading).toBeFocused();
  await expect(roleSelect).toHaveText('Member');

  await roleSelect.click();
  await page.getByRole('option', { name: 'Teacher' }).click();
  await rosterCard.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: 'Group members updated' }),
  ).toBeVisible();
  await expect(membersHeading).toBeFocused();
  await expect(roleSelect).toHaveText('Teacher');

  await page.reload();
  await expect(page.getByRole('combobox', { name: `${studentLabel}: Group roles` })).toHaveText(
    'Teacher',
  );
});

test('Escape clears the roster draft from Add members, and popups consume it first', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  const memberPuts: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'PUT' &&
      request.url().includes(`/groups/${tenant.ids.group}/members`)
    ) {
      memberPuts.push(request.url());
    }
  });

  const rosterCard = page
    .locator('[data-slot="card"]')
    .filter({ has: page.getByText('Members', { exact: true }) });
  const membersHeading = rosterCard.getByRole('heading', { name: 'Members', level: 2 });
  const addButton = rosterCard.getByRole('button', { name: 'Add members' });
  const saveButton = rosterCard.getByRole('button', { name: 'Save', exact: true });
  const spareEmail = tenant.users.spare.email;
  const spareRow = rosterCard.locator('li').filter({ hasText: spareEmail });
  const studentLabel = `student (${tenant.users.student.email})`;
  const roleSelect = rosterCard.getByRole('combobox', { name: `${studentLabel}: Group roles` });

  // Add the spare org member so the draft is dirty before Escape is pressed.
  await addButton.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: `spare (${spareEmail})` }).check();
  await dialog.getByRole('button', { name: 'Add 1 person' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(spareRow).toBeVisible();
  await expect(saveButton).toBeEnabled();

  // The add dialog consumes Escape first: it closes and the draft stays.
  await addButton.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(spareRow).toBeVisible();

  // An open role select consumes Escape first too: the popup closes, the draft
  // keeps the changed role and the added person.
  await roleSelect.click();
  await page.getByRole('option', { name: 'Teacher' }).click();
  await expect(roleSelect).toHaveText('Teacher');
  await roleSelect.click();
  await page.keyboard.press('Escape');
  await expect(roleSelect).toHaveText('Teacher');
  await expect(spareRow).toBeVisible();

  // Focus on Add members, outside the old content wrapper: Escape clears the
  // whole draft, moves focus to the heading, and saves nothing.
  await addButton.focus();
  await expect(addButton).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(membersHeading).toBeFocused();
  await expect(spareRow).toHaveCount(0);
  await expect(roleSelect).toHaveText('Member');
  await expect(saveButton).toBeDisabled();
  expect(memberPuts, 'Escape must not save the roster').toEqual([]);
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
