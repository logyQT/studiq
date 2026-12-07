import { expect, type Locator } from '@playwright/test';

/** The row trigger's accessible name, in either locale. */
const TRIGGER = /^(Więcej akcji|More actions): /;

/**
 * Opens a group row's action menu and returns it.
 *
 * Since #1801 a row shows one three-dot trigger; edit, open, report and delete
 * are items behind it. A case reaches a row control through this menu, and a
 * case that asserts a control is absent opens the menu and checks its items.
 */
export async function openGroupRowMenu(row: Locator): Promise<Locator> {
  await row.getByRole('button', { name: TRIGGER }).click();
  const menu = row.page().getByRole('menu');
  await expect(menu).toBeVisible();
  return menu;
}
