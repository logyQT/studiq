import { expect, test } from '#test/e2e/fixtures/tenant';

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

  const edit = row.getByRole('button', { name: 'Edit group G1' });
  await expect(edit).toBeVisible();
  const editBox = await edit.boundingBox();
  expect(editBox, 'the edit action is rendered').not.toBeNull();
  expect(editBox!.height, 'the edit action is a touch target').toBeGreaterThanOrEqual(44);
  await expect(row.getByRole('button', { name: 'Delete group G1' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Report an issue' })).toBeVisible();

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
