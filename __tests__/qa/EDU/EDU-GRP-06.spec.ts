import { expect, test, type Locator, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs, tenantUser } from '#test/qa/fixtures/tenant';

/**
 * EDU-GRP-06 — the dedicated group page: Members and Roles save independently.
 *
 * The tenant is `org-limit`: the educator (`users.teacher`) owns the case group
 * (`group.manage`), `users.student` and `users.teacher2` are addable org members,
 * and the student's org `member` role gives no roster write, so the same student
 * is the read-only caller in the last phase.
 *
 * The group is created through the product API as the educator (the EDU-GRP-01
 * prerequisite), so every id comes from the tenant and nothing global is touched.
 */

const CASE = 'EDU-GRP-06';
const GROUPS_URL = '/api/v1/organization/groups';
const GROUP_NAME = 'Grupa szczegółów EDU-GRP-06';
const GROUP_DESCRIPTION = 'Grupa z EDU-GRP-06';

/** Polish copy from `ManageGroupsPage` (`apps/web/src/i18n/messages/pl.json`). */
const COPY = {
  openGroup: 'Otwórz grupę',
  addMembers: 'Dodaj członków',
  addMembersTitle: 'Dodaj członków',
  addMembersSearch: 'Szukaj po nazwie lub e-mailu',
  addMembersAdd: 'Dodaj',
  addMembersDone: 'Gotowe',
  membersEmptyTitle: 'Brak członków',
  memberRoles: 'Role w grupie',
  roleTeacher: 'Nauczyciel',
  roleMember: 'Członek',
  markedForRemoval: 'Zostanie usunięty',
  undo: 'Cofnij',
  save: 'Zapisz',
  membersUpdated: 'Skład grupy zaktualizowany',
  rolesHint:
    'Nauczyciel prowadzi tę grupę w zakresie dozwolonym przez swoją rolę organizacyjną; członek tylko czyta treści grupy.',
  namesHidden: 'Widzisz liczbę członków i ich role, ale nie ich nazwiska.',
} as const;

/** English copy, asserted on the same page after the locale switch. */
const EN = {
  addMembers: 'Add members',
  memberRoles: 'Group roles',
  oneMember: '1 member',
  oneTeacher: '1 teacher',
} as const;

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

interface GroupSummary {
  id: string;
  name: string;
  description: string | null;
  memberCount: number;
  teacherCount: number;
  manageVia: 'group.manage' | 'group.member.manage' | null;
}

interface AddableMember {
  id: string;
  email: string;
  fullName: string | null;
  orgRoleName: string;
}

interface GroupMemberRow {
  userId: string;
  role: 'teacher' | 'member';
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  expect(response.ok(), `GET ${url} → ${response.status()} ${await response.text()}`).toBe(true);
  const body = await json<ApiEnvelope<T>>(response);
  expect(body.success, `GET ${url} success`).toBe(true);
  return body.data;
}

function groupRow(page: Page, name: string): Locator {
  return page.locator('table tbody tr').filter({ has: page.getByText(name, { exact: true }) });
}

/** The label the page shows for a member (`rosterLabel`). */
function optionLabel(member: AddableMember): string {
  return member.fullName ? `${member.fullName} (${member.email})` : member.email;
}

/** Create the case group empty, or reuse it and clear its roster. */
async function ensureEmptyGroup(page: Page): Promise<GroupSummary> {
  const groups = await getJson<GroupSummary[]>(page, GROUPS_URL);
  let group = groups.find((candidate) => candidate.name === GROUP_NAME);

  if (!group) {
    const response = await page.request.post(GROUPS_URL, {
      data: { name: GROUP_NAME, description: GROUP_DESCRIPTION },
    });
    expect(response.status(), `POST ${GROUPS_URL} → ${await response.text()}`).toBe(201);
    const created = await json<ApiEnvelope<{ id: string }>>(response);
    group = groups.find((candidate) => candidate.id === created.data.id) ?? {
      id: created.data.id,
      name: GROUP_NAME,
      description: GROUP_DESCRIPTION,
      memberCount: 0,
      teacherCount: 0,
      manageVia: 'group.manage',
    };
  }

  const roster = await getJson<GroupMemberRow[]>(page, `${GROUPS_URL}/${group.id}/members`);
  if (roster.length > 0) {
    const reset = await page.request.put(`${GROUPS_URL}/${group.id}/members`, {
      data: { members: [] },
    });
    expect(reset.ok(), `PUT members reset → ${reset.status()} ${await reset.text()}`).toBe(true);
  }

  return group;
}

async function setLocale(page: Page, locale: 'pl' | 'en'): Promise<void> {
  await page
    .context()
    .addCookies([
      { name: 'NEXT_LOCALE', value: locale, domain: new URL(page.url()).hostname, path: '/' },
    ]);
  await page.reload();
}

test.describe('@case:EDU-GRP-06 @area:EDU @prio:P2 group detail page', () => {
  test('adds members, changes a role, removes a member, and stays read-only for a reader', async ({
    page,
  }) => {
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the org-limit tenant profile`).toBe('org-limit');

    const secondTeacher = tenantUser(tenant, 'teacher2');
    const student = tenantUser(tenant, 'student');

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, tenant, 'teacher', { locale: 'pl', waitFor: /\/edu(\/|$)/ });
    const group = await ensureEmptyGroup(page);

    const addable = await getJson<AddableMember[]>(
      page,
      `${GROUPS_URL}/${group.id}/addable-members`,
    );
    const studentOption = addable.find((member) => member.id === student.id);
    const teacherOption = addable.find((member) => member.id === secondTeacher.id);
    expect(studentOption?.orgRoleName, 'the student is an org member').toBe('member');
    expect(teacherOption?.orgRoleName, 'the second educator is an org teacher').toBe('teacher');

    // --- Step 1: the list row opens the group page --------------------------
    await page.goto('/edu/groups');
    await expect(page).toHaveURL(/\/edu\/groups$/);
    await groupRow(page, GROUP_NAME)
      .getByRole('link', { name: `${COPY.openGroup} ${GROUP_NAME}` })
      .click();
    await expect(page).toHaveURL(new RegExp(`/edu/groups/${group.id}$`));
    await expect(page.getByRole('heading', { name: GROUP_NAME, level: 1 })).toBeVisible();
    await expect(page.getByText(GROUP_DESCRIPTION)).toBeVisible();
    await expect(page.getByText(COPY.membersEmptyTitle, { exact: true })).toBeVisible();

    // --- Step 2: add two org members and save the Members section -----------
    await page.getByRole('button', { name: COPY.addMembers, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: COPY.addMembersTitle });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(COPY.addMembersSearch)).toBeVisible();

    // The search narrows the list; the invitees are not org members, so they never appear.
    await dialog.getByLabel(COPY.addMembersSearch).fill(student.email);
    await expect(dialog.getByRole('listitem')).toHaveCount(1);
    await dialog.getByLabel(COPY.addMembersSearch).fill('');

    for (const option of [studentOption!, teacherOption!]) {
      await dialog
        .getByRole('listitem')
        .filter({ hasText: option.email })
        .getByRole('button', { name: `${COPY.addMembersAdd}: ${optionLabel(option)}` })
        .click();
    }
    await dialog.getByRole('button', { name: COPY.addMembersDone, exact: true }).click();
    await expect(dialog).toHaveCount(0);

    const membersCard = page.locator('[data-slot="card"]').filter({ hasText: COPY.addMembers });
    await membersCard.getByRole('button', { name: COPY.save, exact: true }).click();
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: COPY.membersUpdated }),
      'members save toast',
    ).toBeVisible();

    const rolesCard = page.locator('[data-slot="card"]').filter({ hasText: COPY.rolesHint });
    const studentRole = rolesCard.getByRole('combobox', {
      name: `${optionLabel(studentOption!)}: ${COPY.memberRoles}`,
    });
    const teacherRole = rolesCard.getByRole('combobox', {
      name: `${optionLabel(teacherOption!)}: ${COPY.memberRoles}`,
    });
    await expect(studentRole, 'the student defaults to member').toHaveText(COPY.roleMember);
    await expect(teacherRole, 'the org teacher defaults to teacher').toHaveText(COPY.roleTeacher);
    await expect(page.getByText('2 członkowie', { exact: true })).toBeVisible();
    await expect(page.getByText('1 nauczyciel', { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: GROUP_NAME, level: 1 })).toBeVisible();
    const afterAdd = await getJson<GroupMemberRow[]>(page, `${GROUPS_URL}/${group.id}/members`);
    expect(afterAdd).toEqual(
      expect.arrayContaining([
        { userId: student.id, role: 'member' },
        { userId: secondTeacher.id, role: 'teacher' },
      ]),
    );

    // --- Step 3: change one role and save the Roles section -----------------
    await studentRole.click();
    await page.getByRole('option', { name: COPY.roleTeacher }).click();
    await rolesCard.getByRole('button', { name: COPY.save, exact: true }).click();
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: COPY.membersUpdated }),
      'roles save toast',
    ).toBeVisible();

    await page.reload();
    await expect(
      page.getByRole('combobox', { name: `${optionLabel(studentOption!)}: ${COPY.memberRoles}` }),
      'the saved role survives a reload',
    ).toHaveText(COPY.roleTeacher);

    // --- Step 4: remove the other member; the role save is not undone -------
    const removalLabel = optionLabel(teacherOption!);
    await page
      .locator('[data-slot="card"]')
      .filter({ hasText: COPY.addMembers })
      .getByRole('button', { name: `Usuń członka ${removalLabel}` })
      .click();
    await expect(page.getByText(COPY.markedForRemoval, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: COPY.undo, exact: true }).click();
    await expect(page.getByText(COPY.markedForRemoval, { exact: true })).toHaveCount(0);

    await page
      .locator('[data-slot="card"]')
      .filter({ hasText: COPY.addMembers })
      .getByRole('button', { name: `Usuń członka ${removalLabel}` })
      .click();
    await page
      .locator('[data-slot="card"]')
      .filter({ hasText: COPY.addMembers })
      .getByRole('button', { name: COPY.save, exact: true })
      .click();
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: COPY.membersUpdated }),
      'removal save toast',
    ).toBeVisible();

    await page.reload();
    const afterRemove = await getJson<GroupMemberRow[]>(page, `${GROUPS_URL}/${group.id}/members`);
    expect(afterRemove, 'only the student is left').toEqual([
      { userId: student.id, role: 'teacher' },
    ]);
    await expect(
      page.getByRole('combobox', { name: `${optionLabel(studentOption!)}: ${COPY.memberRoles}` }),
      'the role save was not undone by the removal',
    ).toHaveText(COPY.roleTeacher);
    await expect(page.getByText('1 członek', { exact: true })).toBeVisible();
    await expect(page.getByText('1 nauczyciel', { exact: true })).toBeVisible();

    // --- Step 5: 390 px has no horizontal scroll and the role control fits --
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { name: GROUP_NAME, level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth, 'no horizontal scrollbar at 390 px').toBeLessThanOrEqual(
      overflow.clientWidth,
    );
    const roleBox = await page
      .getByRole('combobox', { name: `${optionLabel(studentOption!)}: ${COPY.memberRoles}` })
      .boundingBox();
    expect(roleBox, 'the role control is rendered').not.toBeNull();
    expect(roleBox!.x, 'the role control starts inside the viewport').toBeGreaterThanOrEqual(0);
    expect(roleBox!.x + roleBox!.width, 'the role control is not clipped').toBeLessThanOrEqual(390);

    // --- Step 6: the same page in English -----------------------------------
    await setLocale(page, 'en');
    await expect(page.getByRole('button', { name: EN.addMembers, exact: true })).toBeVisible();
    await expect(page.getByText(EN.memberRoles, { exact: true })).toBeVisible();
    await expect(page.getByText(EN.oneMember, { exact: true })).toBeVisible();
    await expect(page.getByText(EN.oneTeacher, { exact: true })).toBeVisible();

    // --- Step 7: the read-only caller sees the roster, no write control -----
    await page.request.post('/api/v1/auth/logout');
    await loginAs(page, tenant, 'student', { locale: 'pl', waitFor: /\/app(\/|$)/ });
    await page.goto(`/edu/groups/${group.id}`);
    await expect(page.getByRole('heading', { name: GROUP_NAME, level: 1 })).toBeVisible();
    await expect(page.getByText(COPY.namesHidden)).toHaveCount(2);
    await expect(page.getByRole('button', { name: COPY.addMembers })).toHaveCount(0);
    await expect(page.getByRole('button', { name: COPY.save })).toHaveCount(0);
    await expect(page.getByRole('button', { name: COPY.undo })).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);

    const refused = await page.request.fetch(`${GROUPS_URL}/${group.id}/members`, {
      method: 'PUT',
      data: { members: [{ userId: student.id, role: 'teacher' }] },
    });
    expect(refused.status(), 'the roster write is still refused').toBe(403);

    expect(pageErrors, 'uncaught page errors').toEqual([]);
  });
});
