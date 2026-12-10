import { expect, test } from '#test/e2e/fixtures/tenant';
import { openGroupRowMenu } from '#test/helpers/group-row-menu';

/**
 * The `lg` switch for the groups list. The seeded tenant's teacher owns `G1`
 * (two members, one teacher), so the stacked row has both counts to show.
 *
 * Both surfaces stay in the DOM and CSS picks one; the assertions use visibility,
 * not presence. `resolveGroupSurface` went with the JS switch: a CSS `lg:` branch
 * means a wide viewport never paints the stacked rows first.
 */

test('below lg the list stacks and the whole row opens the group', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/edu/groups');

  const list = page.getByTestId('group-mobile-list');
  await expect(list).toBeVisible();
  await expect(page.locator('table')).toBeHidden();

  const openLink = list.getByRole('link', { name: 'Open group G1' });
  await expect(openLink).toBeVisible();
  const row = list.getByRole('listitem').filter({ hasText: 'Open group G1' });
  await expect(row).toContainText('2 members');
  await expect(row).toContainText('1 teacher');

  const openBox = await openLink.boundingBox();
  expect(openBox, 'the row is the open target').not.toBeNull();
  expect(openBox!.height, 'the open target is a touch target').toBeGreaterThanOrEqual(44);

  const trigger = row.getByRole('button', { name: 'More actions: G1' });
  await expect(trigger).toBeVisible();
  const triggerBox = await trigger.boundingBox();
  expect(triggerBox, 'the action trigger is rendered').not.toBeNull();
  expect(triggerBox!.height, 'the action trigger is a touch target').toBeGreaterThanOrEqual(44);

  const menu = await openGroupRowMenu(row);
  // The content zooms in from 95%; measure each item's settled box, not the frame.
  await menu.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  for (const item of ['Edit', 'Open group', 'Report group', 'Delete']) {
    const entry = menu.getByRole('menuitem', { name: item });
    await expect(entry).toBeVisible();
    const box = await entry.boundingBox();
    expect(box, `the ${item} item is rendered`).not.toBeNull();
    expect(box!.height, `the ${item} item is a touch target`).toBeGreaterThanOrEqual(44);
  }
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth, 'no horizontal scrollbar at 390 px').toBeLessThanOrEqual(
    overflow.clientWidth,
  );

  await openLink.click({ position: { x: 4, y: 4 } });
  await expect(page).toHaveURL(new RegExp(`/edu/groups/${tenant.ids.group}$`));
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();
});

test('at 768 the list still stacks', async ({ page, loginAs }) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto('/edu/groups');

  await expect(page.getByTestId('group-mobile-list')).toBeVisible();
  await expect(page.locator('table')).toBeHidden();
  await expect(page.getByRole('columnheader', { name: 'Members' })).toBeHidden();
});

test('at lg the list returns to the table', async ({ page, loginAs }) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/edu/groups');

  await expect(page.locator('table')).toBeVisible();
  await expect(page.getByTestId('group-mobile-list')).toBeHidden();
  await expect(page.getByRole('columnheader', { name: 'Members' })).toBeVisible();
});

test('at lg the table menu items keep the compact height', async ({ page, loginAs }) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/edu/groups');

  const row = page.getByRole('row').filter({ hasText: 'G1' });
  const menu = await openGroupRowMenu(row);
  await menu.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished));
  });
  const item = menu.getByRole('menuitem', { name: 'Edit' });
  const box = await item.boundingBox();
  expect(box, 'the table item is rendered').not.toBeNull();
  expect(box!.height, 'the touch floor stays on the stacked row').toBeLessThan(44);
});

test('the delete confirmation is one dialog at 390 and at 1440', async ({ page, loginAs }) => {
  await loginAs('teacher');

  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/edu/groups');

    // Both surfaces stay in the DOM, so a confirmation rendered per row mounts
    // once per surface; Radix `hideOthers` then hides each copy from the other
    // and `getByRole` finds none.
    const row =
      width < 1024
        ? page
            .getByTestId('group-mobile-list')
            .getByRole('listitem')
            .filter({ has: page.getByRole('button', { name: 'More actions: G1' }) })
        : page
            .getByRole('row')
            .filter({ has: page.getByRole('button', { name: 'More actions: G1' }) });

    await (await openGroupRowMenu(row)).getByRole('menuitem', { name: 'Delete' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog, `one delete confirmation at ${width} px`).toHaveCount(1);
    await expect(dialog.getByText('Delete group?', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(row, `cancelling keeps the row at ${width} px`).toBeVisible();
  }
});

test('below lg Add members opens a bottom drawer and returns focus', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  const addButton = page.getByRole('button', { name: 'Add members' });
  await addButton.click();

  const drawer = page.locator('[data-vaul-drawer]');
  await expect(drawer).toBeVisible();
  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
  await expect(drawer.getByLabel('Search by name or email')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Add 0 people' })).toBeDisabled();

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(addButton).toBeFocused();

  const spareEmail = tenant.users.spare.email;
  await addButton.click();
  await drawer.getByRole('checkbox', { name: `spare (${spareEmail})` }).check();
  await drawer.getByRole('button', { name: 'Add 1 person' }).click();

  await expect(drawer).toHaveCount(0);
  await expect(addButton).toBeFocused();
  await expect(page.locator('li').filter({ hasText: spareEmail })).toBeVisible();
});

test('below lg the add-members drawer takes focus and traps Tab', async ({
  page,
  tenant,
  loginAs,
}) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  const drawer = page.locator('[data-vaul-drawer]');
  const search = drawer.getByLabel('Search by name or email');
  await page.getByRole('button', { name: 'Add members' }).click();
  await expect(drawer).toBeVisible();

  // Opening the drawer moves focus into it. Vaul skips Radix's mount focus by
  // default, so without an initial focus the trigger keeps it and Tab walks the
  // page behind first.
  await expect(search).toBeFocused();

  // Checking one person enables the confirm action, which is the last control.
  await drawer.getByRole('checkbox', { name: `spare (${tenant.users.spare.email})` }).check();
  const confirm = drawer.getByRole('button', { name: 'Add 1 person' });
  await expect(confirm).toBeEnabled();

  // Tab stays inside the drawer for a full cycle; the page behind is unreachable.
  for (let step = 0; step < 12; step += 1) {
    await page.keyboard.press('Tab');
    expect(
      await drawer.evaluate((element) => element.contains(document.activeElement)),
      `Tab step ${step} keeps focus in the drawer`,
    ).toBe(true);
  }

  await confirm.focus();
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await expect(confirm).toBeFocused();
});

test('at lg Add members keeps the dialog and returns focus', async ({ page, tenant, loginAs }) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  const addButton = page.getByRole('button', { name: 'Add members' });
  await addButton.click();
  await expect(page.locator('[data-slot="dialog-content"]')).toBeVisible();
  await expect(page.locator('[data-vaul-drawer]')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-slot="dialog-content"]')).toHaveCount(0);
  await expect(addButton).toBeFocused();
});

test('at 768 the drawer actions stay 44 px', async ({ page, tenant, loginAs }) => {
  await loginAs('teacher');
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(`/edu/groups/${tenant.ids.group}`);
  await expect(page.getByRole('heading', { name: 'G1', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Add members' }).click();
  const drawer = page.locator('[data-vaul-drawer]');
  await expect(drawer).toBeVisible();

  for (const action of [
    drawer.getByRole('button', { name: 'Cancel', exact: true }),
    drawer.getByRole('button', { name: 'Add 0 people' }),
  ]) {
    const box = await action.boundingBox();
    expect(box, 'the drawer action is rendered').not.toBeNull();
    expect(box!.height, 'the drawer action is a touch target').toBeGreaterThanOrEqual(44);
  }
});
