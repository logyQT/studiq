import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { shortHash } from '#test/e2e/fixtures/ids';
import { json } from '#test/helpers/json';
import { buildAccount, createSeedDb, seedTenantGraph, tenantId } from '#test/helpers/tenant-seed';

/**
 * #1877 — a real invitation must be accepted through the UI to Done.
 *
 * The invitation is created through the product API, never by an INSERT, so the
 * accept path reads the row the product writes. Accounts go through the Admin
 * API only because a confirmed address is what the register form's activation
 * link would produce.
 */
test.setTimeout(90_000);

const PASSWORD = 'Seed4Test!';

interface InviteTenant {
  orgId: string;
  groupId: string;
  roleIds: { admin: string; teacher: string; member: string };
  managerEmail: string;
}

/** One isolated org per test: a manager with `org.invitation.manage`, system roles, one class. */
async function seedInviteTenant(info: {
  title: string;
  project: { name: string };
}): Promise<InviteTenant> {
  const db = createSeedDb();
  const tag = `${shortHash(`${info.title}:${info.project.name}`)}${Date.now().toString(36)}${crypto.randomUUID().slice(0, 6)}`;
  const key = `setup-invite-accept:${tag}`;

  const manager = buildAccount(key, 'manager', 'manager', {
    email: `e2e+${tag}+manager@test.local`,
    name: 'manager',
  });

  const graph = await seedTenantGraph(db, {
    key,
    org: { id: tenantId(key, 'org'), name: `e2e invites ${tag}` },
    defaultGroup: { id: tenantId(key, 'group'), name: 'Class A', isDefault: false },
    extraGroups: [],
    owner: manager,
    members: [],
    ownerOrgRole: 'admin',
  });

  if (!graph.orgId || !graph.defaultGroupId) throw new Error('invite tenant: no org or class');
  const { admin, teacher, member } = graph.roleIds;
  if (!admin || !teacher || !member) throw new Error('invite tenant: a system org role is missing');

  return {
    orgId: graph.orgId,
    groupId: graph.defaultGroupId,
    roleIds: { admin, teacher, member },
    managerEmail: manager.email,
  };
}

/** A confirmed account with the persona its activation would carry. */
async function createAccount(
  email: string,
  accountType: 'student' | 'educator' | 'manager',
): Promise<string> {
  const db = createSeedDb();
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    app_metadata: { account_type: accountType },
    user_metadata: { name: email, email_verified: true, account_type: accountType },
  });
  if (error) throw new Error(`create ${email}: ${error.message}`);
  return data.user.id;
}

/** A confirmed account with no persona anywhere; the invitation types it. */
async function createUntypedAccount(email: string): Promise<string> {
  const db = createSeedDb();
  const { data, error } = await db.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: true,
    user_metadata: { name: email, email_verified: true },
  });
  if (error) throw new Error(`create ${email}: ${error.message}`);
  return data.user.id;
}

async function signIn(page: Page, email: string, orgId?: string): Promise<void> {
  const response = await page.request.post('/api/v1/auth/login', {
    data: { email, password: PASSWORD },
    maxRetries: 2,
  });
  if (!response.ok()) {
    throw new Error(`login ${email}: ${response.status()} ${await response.text()}`);
  }
  if (orgId) {
    await page.context().addCookies([
      {
        name: 'active_org_id',
        value: orgId,
        domain: new URL(response.url()).hostname,
        path: '/',
        httpOnly: true,
      },
    ]);
  }
}

function tokenFrom(inviteLink: string): string {
  const token = new URL(inviteLink).searchParams.get('token');
  expect(token, `inviteLink carries no token: ${inviteLink}`).toMatch(/^[0-9a-f]{32}$/);
  return token!;
}

interface BulkInviteResponse {
  success?: boolean;
  data?: { results?: { success?: boolean; data?: { inviteLink?: string } }[] };
}

async function createOrgInvite(page: Page, email: string, roleId: string): Promise<string> {
  const response = await page.request.post('/api/v1/organization/invites/bulk', {
    data: { invitations: [{ email, targetOrgRoleId: roleId }] },
  });
  const body = await json<BulkInviteResponse>(response);
  expect(response.status(), JSON.stringify(body)).toBeLessThan(300);
  const link = body.data?.results?.[0]?.data?.inviteLink;
  expect(link, `bulk invite returned no inviteLink: ${JSON.stringify(body)}`).toBeTruthy();
  return tokenFrom(link!);
}

interface SingleInviteResponse {
  success?: boolean;
  data?: { inviteLink?: string };
}

async function createClassInvite(
  page: Page,
  email: string,
  roleId: string,
  groupId: string,
): Promise<string> {
  const response = await page.request.post('/api/v1/organization/invites', {
    data: { email, targetOrgRoleId: roleId, groupId, groupRole: 'member' },
  });
  const body = await json<SingleInviteResponse>(response);
  expect(response.status(), JSON.stringify(body)).toBeLessThan(300);
  const link = body.data?.inviteLink;
  expect(link, `class invite returned no inviteLink: ${JSON.stringify(body)}`).toBeTruthy();
  return tokenFrom(link!);
}

async function claimedAccountType(request: APIRequestContext): Promise<unknown> {
  const response = await request.get('/api/v1/auth/me');
  expect(response.ok(), 'GET /api/v1/auth/me').toBe(true);
  const body = await json<{ data?: { claimedAccountType?: unknown } }>(response);
  return body.data?.claimedAccountType;
}

async function profileRow(userId: string) {
  const db = createSeedDb();
  const { data, error } = await db
    .from('profiles')
    .select('account_type, personal_plan_key, setup_completed_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(`profiles read: ${error.message}`);
  return data;
}

/** Reach the join form at the intent URL the `/join` handoff builds, then confirm. */
async function acceptInvitation(page: Page, token: string): Promise<number> {
  await page.goto(`/setup?intent=join&token=${encodeURIComponent(token)}`);
  await expect(page.locator('#setup-invite-code')).toHaveValue(token);

  const response = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/v1/setup/finalize',
  );
  await page.getByRole('button', { name: t('Setup.join.submit') }).click();
  return (await response).status();
}

test.describe('#1877 — accept an invitation through the UI', () => {
  test('an educator invitation lands on Done with the educator destination', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+teacher-invitee@test.local`;
    const inviteeId = await createAccount(inviteeEmail, 'educator');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    expect(await acceptInvitation(inviteePage, token)).toBe(200);

    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.educator_button') }),
    ).toBeVisible();

    expect(await claimedAccountType(inviteePage.request)).toBe('educator');
    expect(await profileRow(inviteeId)).toMatchObject({
      account_type: 'educator',
      personal_plan_key: 'free',
    });

    await invitee.close();
  });

  test('a member invitation lands on Done with the student destination', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+member-invitee@test.local`;
    const inviteeId = await createAccount(inviteeEmail, 'student');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.member);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    expect(await acceptInvitation(inviteePage, token)).toBe(200);

    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.student_button') }),
    ).toBeVisible();

    expect(await claimedAccountType(inviteePage.request)).toBe('student');
    expect(await profileRow(inviteeId)).toMatchObject({
      account_type: 'student',
      personal_plan_key: 'free',
    });

    await invitee.close();
  });

  test('a class invitation for an existing org member keeps the student persona', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+class-invitee@test.local`;
    const inviteeId = await createAccount(inviteeEmail, 'student');
    const db = createSeedDb();
    const { error } = await db.from('org_members').insert({
      organization_id: tenant.orgId,
      user_id: inviteeId,
      org_role_id: tenant.roleIds.member,
    });
    if (error) throw new Error(`org membership: ${error.message}`);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createClassInvite(
      page,
      inviteeEmail,
      tenant.roleIds.member,
      tenant.groupId,
    );

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail, tenant.orgId);

    expect(await acceptInvitation(inviteePage, token)).toBe(200);

    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.student_button') }),
    ).toBeVisible();

    expect(await claimedAccountType(inviteePage.request)).toBe('student');

    const { data: membership } = await db
      .from('group_members')
      .select('role')
      .eq('group_id', tenant.groupId)
      .eq('user_id', inviteeId)
      .maybeSingle();
    expect(membership, 'the class invitation must join the invited class').toMatchObject({
      role: 'member',
    });

    await invitee.close();
  });

  test('a reload after the accept stays Done, not the join step', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+reload-invitee@test.local`;
    await createAccount(inviteeEmail, 'educator');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    expect(await acceptInvitation(inviteePage, token)).toBe(200);
    const done = inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') });
    await expect(done).toBeVisible();

    // The handoff is dropped from the URL before the app's own navigation, so a
    // reload resolves the completion fact from the server, not the spent token.
    await expect(inviteePage).toHaveURL(/\/setup$/);

    await inviteePage.reload();
    await expect(done).toBeVisible();
    await expect(inviteePage.locator('#setup-invite-code')).toHaveCount(0);

    await inviteePage.goto('/setup');
    await expect(done).toBeVisible();

    await invitee.close();
  });

  test('an untyped account joins an educator invitation without choosing a persona', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+untyped-teacher@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    await inviteePage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(inviteePage).toHaveURL(/\/setup\?intent=join&token=/);
    await expect(inviteePage.locator('#setup-invite-code')).toHaveValue(token);
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.type.title') }),
    ).toHaveCount(0);

    const response = inviteePage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(200);

    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.educator_button') }),
    ).toBeVisible();
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.type.title') }),
    ).toHaveCount(0);

    expect(await claimedAccountType(inviteePage.request)).toBe('educator');
    expect(await profileRow(inviteeId)).toMatchObject({
      account_type: 'educator',
      personal_plan_key: 'free',
    });

    await invitee.close();
  });
});
