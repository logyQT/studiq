import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';

const PASSWORD = 'pass';
const ORGS = /WSB Merito|UE Wrocław/;

/** A manager signs in; the landing chain (document → /dashboard → orgs → area) outlives 6 s. */
async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('manager@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  await page.waitForURL(/\/manage/, { timeout: 15_000 });
}

/**
 * The dev organisations are already set up, which hides the card. One teacher and no
 * group make `invite_teachers` done and `create_group` undone: a spec that answers every
 * source empty cannot tell a step predicate from a constant, and every row would read
 * "undone" even if the predicate were broken.
 */
const TEACHER_ROW = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'teacher@dev.local',
  full_name: 'Teacher',
  orgRoleName: 'teacher',
  entitlementProfile: 'all',
  created_at: '2026-01-01T00:00:00.000Z',
};

const ADMIN_ROW = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'manager@dev.local',
  full_name: 'Manager',
  orgRoleName: 'admin',
  entitlementProfile: 'all',
  created_at: '2026-01-01T00:00:00.000Z',
};

function stubOrgData(page: Page, members: unknown[] = [TEACHER_ROW], groups: unknown[] = []) {
  const answer = (pattern: string, data: unknown) =>
    page.route(pattern, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data } })
        : route.continue(),
    );

  return Promise.all([
    answer('**/api/v1/organization/groups', groups),
    answer('**/api/v1/organization/members*', members),
  ]);
}

/** One step row, by its label; the card draws no count, so the label carries the state. */
function stepLabel(page: Page, key: string) {
  return page.getByRole('link', { name: t(`NextSteps.steps.${key}`) }).locator('span');
}

function isSetupEvent(value: unknown): value is { event?: string; persona?: string } {
  return typeof value === 'object' && value !== null;
}

/** Capture the browser's setup events while the route still answers success. */
function captureSetupEvents(page: Page) {
  const events: Array<{ event?: string; persona?: string }> = [];
  void page.route('**/api/v1/setup/events', (route) => {
    if (route.request().method() === 'POST') {
      const body: unknown = route.request().postDataJSON();
      if (isSetupEvent(body)) events.push(body);
    }
    return route.fulfill({ json: { success: true, data: { recorded: true } } });
  });
  return events;
}

/** The admin row is the manager's own membership, not an invited teacher. */
test('the manager with only the admin row sees the teacher invitation open and not all done', async ({
  page,
}) => {
  await stubOrgData(page, [ADMIN_ROW]);
  await login(page);

  const card = page.getByText(t('NextSteps.title'));
  await expect(card).toBeVisible();
  await expect(stepLabel(page, 'invite_teachers')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.getByText(t('NextSteps.all_done_title'))).toHaveCount(0);
});

/** The manager's Next steps card: shown per organisation, dismissed per organisation (#1328). */
test('the manager dismisses the card in one organisation and sees it again in the other', async ({
  page,
}) => {
  const events = captureSetupEvents(page);
  await stubOrgData(page);
  await login(page);

  const card = page.getByText(t('NextSteps.title'));
  const switcher = page.getByRole('button', { name: ORGS });
  await expect(switcher).toBeVisible();
  await expect(card).toBeVisible();
  await expect(stepLabel(page, 'invite_teachers')).toHaveCSS(
    'text-decoration-line',
    'line-through',
  );
  await expect(stepLabel(page, 'create_group')).toHaveCSS('text-decoration-line', 'none');

  await page.getByRole('button', { name: t('A11y.dismiss_checklist') }).click();
  await expect(card).toBeHidden();
  await expect
    .poll(() => events.filter((entry) => entry.event === 'setup.checklist_dismissed'))
    .toEqual([{ event: 'setup.checklist_dismissed', persona: 'manager' }]);
  await page.reload();
  await expect(switcher).toBeVisible();
  await expect(card).toBeHidden();

  const current = await switcher.innerText();
  const other = current.includes('WSB Merito') ? 'UE Wrocław' : 'WSB Merito';
  await switcher.click();
  await page.getByRole('menuitem', { name: new RegExp(other) }).click();
  await expect(switcher).toContainText(other);
  await expect(card).toBeVisible();
});

/** Completion is posted once with the persona label; a reload of the same card does not re-post. */
test('the manager completion event fires once and survives a reload', async ({ page }) => {
  const events = captureSetupEvents(page);
  await page.route('**/api/v1/me/entitlements', (route) =>
    route.fulfill({
      json: {
        success: true,
        data: {
          orgId: 'any',
          entitlements: ['branding'],
          limits: {},
          plan: { primary: null, sources: [] },
        },
      },
    }),
  );
  await page.route(/\/api\/v1\/organization\/[0-9a-f-]{36}$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: { success: true, data: { logo_url: 'logo.png', brand_color: null } },
        })
      : route.continue(),
  );
  await page.route('**/api/v1/organization/groups', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { success: true, data: [{ id: 'g1', name: 'Group' }] } })
      : route.continue(),
  );
  await page.route('**/api/v1/organization/members*', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: {
            success: true,
            data: [{ id: 'u1', orgRoleName: 'teacher', entitlementProfile: 'all' }],
          },
        })
      : route.continue(),
  );
  await login(page);

  const card = page
    .locator('[data-slot="card"]')
    .filter({ hasText: t('NextSteps.all_done_title') });
  await expect(card).toBeVisible();
  await expect(card).toContainText(t('NextSteps.all_done_desc'));
  await expect
    .poll(() => events.filter((entry) => entry.event === 'setup.checklist_completed'))
    .toEqual([{ event: 'setup.checklist_completed', persona: 'manager' }]);

  await page.reload();
  await expect(card).toBeVisible();
  // Give the effect a tick after the reload; the browser flag keeps the count at one.
  await page.waitForTimeout(500);
  expect(events.filter((entry) => entry.event === 'setup.checklist_completed')).toHaveLength(1);
});

/** The Next steps card belongs to the page's persona: a manager gets no teacher card on /edu. */
test('a manager gets no teacher checklist on /edu', async ({ page }) => {
  await login(page);

  await page.goto('/edu');
  await expect(page.getByText(t('NextSteps.title'))).toHaveCount(0);
});
