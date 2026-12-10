import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { shortHash } from '#test/e2e/fixtures/ids';
import { json } from '#test/helpers/json';
import { buildAccount, createSeedDb, seedTenantGraph, tenantId } from '#test/helpers/tenant-seed';

/**
 * #1877 — a real invitation must be accepted through the UI to Done.
 *
 * The operator pressed „Dołącz” on an educator invitation and the shell re-rendered
 * the join step; the token was spent meanwhile, so the retry could not finish the
 * flow. The API was proven, the UI never was: the cases below are the gap. They
 * also cover the clickable path (a card picked on the type step, then a code
 * pasted), the persona the invitation names winning over that pick, the class
 * refusal leaving the token unspent, and the step between Confirm and Done never
 * painting again.
 *
 * Every case seeds its own org, accounts and invitation. The invitation itself is
 * always created through the product API (`/organization/invites/bulk` or
 * `/organization/invites`), never by an INSERT, so the row the accept path reads
 * is the row the product writes. Accounts go through the Admin API only because a
 * confirmed address is what the register form's activation link would produce.
 */
test.setTimeout(90_000);

const PASSWORD = 'Seed4Test!';

interface InviteTenant {
  orgId: string;
  groupId: string;
  roleIds: { admin: string; teacher: string; member: string };
  managerEmail: string;
}

/**
 * One isolated org per test: a manager who holds `org.invitation.manage`, the
 * org's three system roles and one class. The key carries the run's tag, so a
 * rerun never inherits an accepted invitation or a finished account.
 */
async function seedInviteTenant(info: {
  title: string;
  project: { name: string };
}): Promise<InviteTenant> {
  const db = createSeedDb();
  // `--repeat-each` runs two copies of one test at the same time with the same
  // title and project, so the clock alone can hand both copies the same key.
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

/** A confirmed account with the persona its activation would carry. The register
 * form no longer asks for one: an invited signup is typed from the invitation
 * row at activation (ADR-0016 §4.5), so the claim is already set when the setup
 * shell first renders.
 */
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

/** The membership the caller's first space holds, written the way an accept writes it. */
async function addMembership(userId: string, orgId: string, roleId: string): Promise<void> {
  const db = createSeedDb();
  const { error } = await db.from('org_members').insert({
    organization_id: orgId,
    user_id: userId,
    org_role_id: roleId,
  });
  if (error) throw new Error(`org membership: ${error.message}`);
}

/**
 * Make an account the one every "completed" case needs: a first run that already
 * finished. The packet is the product's own (a deliberate student skip counts as
 * completion, slice 4), so the row carries the marker a real finished run writes.
 */
async function completeSetup(
  page: Page,
  accountType: 'student' | 'educator' | 'manager' = 'student',
): Promise<void> {
  const response = await page.request.post('/api/v1/setup/finalize', {
    data: { action: 'skip', accountType, idempotencyKey: crypto.randomUUID() },
  });
  if (!response.ok()) {
    throw new Error(`complete setup: ${response.status()} ${await response.text()}`);
  }
}

/**
 * A confirmed account with no persona anywhere: no claim and no
 * `user_metadata.account_type`. This is the caller the invitation must type
 * (ADR-0016 §4.5), and the state the proxy gates to `/setup`.
 */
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

/**
 * Sign in through the real API, then write the active-org hint the app writes
 * when it resolves a dashboard. The setup shell does not need it; the invitation
 * endpoints scope the caller's membership to it.
 */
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

/** The invitation token from the product's own create response. */
function tokenFrom(inviteLink: string): string {
  const token = new URL(inviteLink).searchParams.get('token');
  expect(token, `inviteLink carries no token: ${inviteLink}`).toMatch(/^[0-9a-f]{32}$/);
  return token!;
}

interface BulkInviteResponse {
  success?: boolean;
  data?: { results?: { success?: boolean; data?: { inviteLink?: string } }[] };
}

/** An org invitation, created as the manager through the bulk API. */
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

/** A class invitation for an existing org member, created as the manager. */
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

/** The claim the session carries, read through the product's own endpoint. */
async function claimedAccountType(request: APIRequestContext): Promise<unknown> {
  const response = await request.get('/api/v1/auth/me');
  expect(response.ok(), 'GET /api/v1/auth/me').toBe(true);
  const body = await json<{ data?: { user?: { app_metadata?: { account_type?: unknown } } } }>(
    response,
  );
  return body.data?.user?.app_metadata?.account_type;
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

/**
 * Reach the join form at the intent URL the `/join` handoff builds, then press
 * the one confirm and wait for the packet.
 */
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

/**
 * Hold the post-accept `/setup/state` read for longer than the transition should
 * take. The shell must not wait for it: a Done that waits is the window in which
 * the step it left paints again (M1).
 */
async function holdStateRead(page: Page): Promise<void> {
  await page.route('**/api/v1/setup/state', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await route.continue();
  });
}

/** Answer the post-accept `/setup/state` read with a failure (M3). */
async function failStateRead(page: Page): Promise<void> {
  await page.route('**/api/v1/setup/state', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'INTERNAL_SERVER' }),
    }),
  );
}

/**
 * Let the accept reach the server, then hold its response. `route.fetch()`
 * resolves only after the server answered, so the commit is already written when
 * the test reloads; only the delivery of that answer is late.
 */
async function holdFinalizeResponse(page: Page): Promise<void> {
  await page.route('**/api/v1/setup/finalize', async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    // A reload during the hold aborts this request; the commit still stands.
    await route.fulfill({ response }).catch(() => undefined);
  });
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

    // Done paints before the two refetches and the URL replace (M1). The
    // handoff is dropped from that URL, so wait for the app's own navigation
    // before a full document load: a reload of the spent handoff would reopen
    // the join step, which is the state this case exists to leave behind.
    await expect(inviteePage).toHaveURL(/\/setup$/);

    // The completion fact is server state: a full document load must resolve the
    // same answer, whatever the shell kept in memory.
    await inviteePage.reload();
    await expect(done).toBeVisible();
    await expect(inviteePage.locator('#setup-invite-code')).toHaveCount(0);

    await inviteePage.goto('/setup');
    await expect(done).toBeVisible();

    await invitee.close();
  });

  /**
   * D-R2-1 — a reload inside the accept window must land on Done.
   *
   * The accept is committed, the response is held and the document reloads at
   * 0.4 s: the reloaded page carries the spent token in its URL and an access
   * token that predates the write, so `/setup/state` is the only source that says
   * the run is complete. That fact outranks the handoff, and the URL follows, so
   * a second reload is clean too.
   */
  test('a reload while the accept response is held lands on Done', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+reload-window@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    await inviteePage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(inviteePage.locator('#setup-invite-code')).toHaveValue(token);

    await holdFinalizeResponse(inviteePage);

    const request = inviteePage.waitForRequest(
      (req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    await request;

    // The operator's window: the server has committed, the document has not.
    await inviteePage.waitForTimeout(400);
    await inviteePage.reload();

    const done = inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') });
    await expect(done).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.educator_button') }),
    ).toBeVisible();
    // Neither the join form nor a disabled spent-token primary is the screen.
    await expect(inviteePage.locator('#setup-invite-code')).toHaveCount(0);
    await expect(inviteePage.getByRole('button', { name: t('Setup.join.submit') })).toHaveCount(0);
    await expect(inviteePage).toHaveURL(/\/setup$/);

    // Done is a server fact, and the address bar no longer carries the token.
    await inviteePage.reload();
    await expect(done).toBeVisible();
    await expect(inviteePage.locator('#setup-invite-code')).toHaveCount(0);

    expect(await claimedAccountType(inviteePage.request)).toBe('educator');
    expect(await profileRow(inviteeId)).toMatchObject({
      account_type: 'educator',
      personal_plan_key: 'free',
    });

    await invitee.close();
  });

  /**
   * D-R2-1, the belt: a tab that never saw the response still holds the old
   * handoff URL. The account is completed, so its reload renders Done and drops
   * the token, whatever that URL still says.
   */
  test('a second tab holding the spent handoff reloads to Done', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+stale-tab@test.local`;
    await createAccount(inviteeEmail, 'educator');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    // The old tab, opened at the handoff while the token was still unspent.
    const stale = await invitee.newPage();
    await stale.goto(`/setup?intent=join&token=${encodeURIComponent(token)}`);
    await expect(stale.locator('#setup-invite-code')).toHaveValue(token);

    expect(await acceptInvitation(inviteePage, token)).toBe(200);
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();

    await stale.reload();

    await expect(
      stale.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(stale.locator('#setup-invite-code')).toHaveCount(0);
    await expect(stale.getByRole('button', { name: t('Setup.join.submit') })).toHaveCount(0);
    // The spent token's message is the state this tab must leave behind.
    await expect(stale.getByText(t('Setup.join.already_used'))).toHaveCount(0);
    await expect(stale).toHaveURL(/\/setup$/);

    await invitee.close();
  });

  /**
   * R3-B1 — a completed account is not the same as a spent invitation.
   *
   * The marker says the first run finished; it says nothing about the token in
   * the URL. A fresh invitation to a second org must reach the join action,
   * accept, and land on Done with a membership in the new org — a completed
   * account is the normal caller of that flow.
   */
  test('a completed student accepts a fresh invitation to a second org', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const second = await seedInviteTenant(testInfo);
    const tag = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 6)}`;
    const studentEmail = `e2e+${tag}+second-org@test.local`;
    const studentId = await createAccount(studentEmail, 'student');
    await addMembership(studentId, tenant.orgId, tenant.roleIds.member);

    const student = await browser.newContext();
    const studentPage = await student.newPage();
    await signIn(studentPage, studentEmail, tenant.orgId);
    await completeSetup(studentPage);

    await signIn(page, second.managerEmail, second.orgId);
    const token = await createOrgInvite(page, studentEmail, second.roleIds.teacher);

    // The link the invitation e-mail carries, opened by an account whose first
    // run is already over.
    await studentPage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(studentPage).toHaveURL(/\/setup\?intent=join&token=/);
    await expect(studentPage.locator('#setup-invite-code')).toHaveValue(token);
    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toHaveCount(0);
    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.type.title') }),
    ).toHaveCount(0);

    const response = studentPage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await studentPage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(200);

    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(
      studentPage.getByRole('button', { name: t('Setup.done.student_button') }),
    ).toBeVisible();
    await expect(studentPage).toHaveURL(/\/setup$/);

    // The second membership is the join's own write; the first one is untouched.
    const db = createSeedDb();
    const { data: memberships } = await db
      .from('org_members')
      .select('organization_id')
      .eq('user_id', studentId);
    expect(memberships?.map((row) => row.organization_id).toSorted()).toEqual(
      [tenant.orgId, second.orgId].toSorted(),
    );
    expect(await claimedAccountType(studentPage.request)).toBe('student');
    expect(await profileRow(studentId)).toMatchObject({
      account_type: 'student',
      personal_plan_key: 'free',
    });

    await student.close();
  });

  /**
   * The same rule for a class invitation: a completed member is exactly who a
   * class invite is for. The token names no persona, so the accept must leave
   * the caller's own persona alone.
   */
  test('a completed student accepts a fresh class invitation without changing persona', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 6)}`;
    const studentEmail = `e2e+${tag}+completed-class@test.local`;
    const studentId = await createAccount(studentEmail, 'student');
    await addMembership(studentId, tenant.orgId, tenant.roleIds.member);

    const student = await browser.newContext();
    const studentPage = await student.newPage();
    await signIn(studentPage, studentEmail, tenant.orgId);
    await completeSetup(studentPage);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createClassInvite(
      page,
      studentEmail,
      tenant.roleIds.member,
      tenant.groupId,
    );

    await studentPage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(studentPage).toHaveURL(/\/setup\?intent=join&token=/);
    await expect(studentPage.locator('#setup-invite-code')).toHaveValue(token);
    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toHaveCount(0);

    const response = studentPage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await studentPage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(200);

    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();

    const db = createSeedDb();
    const { data: membership } = await db
      .from('group_members')
      .select('role')
      .eq('group_id', tenant.groupId)
      .eq('user_id', studentId)
      .maybeSingle();
    expect(membership, 'the class invitation must join the invited class').toMatchObject({
      role: 'member',
    });
    expect(await claimedAccountType(studentPage.request)).toBe('student');
    expect(await profileRow(studentId)).toMatchObject({ account_type: 'student' });

    await student.close();
  });

  /**
   * The other half of R3-B1, and the round-2 rule kept: a token the server
   * refuses is not a step to re-open. A completed account lands on Done and the
   * address bar follows it.
   */
  test('a completed student opening a spent token lands on Done', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const second = await seedInviteTenant(testInfo);
    const tag = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 6)}`;
    const studentEmail = `e2e+${tag}+spent-completed@test.local`;
    const studentId = await createAccount(studentEmail, 'student');
    await addMembership(studentId, tenant.orgId, tenant.roleIds.member);

    const student = await browser.newContext();
    const studentPage = await student.newPage();
    await signIn(studentPage, studentEmail, tenant.orgId);
    await completeSetup(studentPage);

    await signIn(page, second.managerEmail, second.orgId);
    const token = await createOrgInvite(page, studentEmail, second.roleIds.member);

    // Spend it through the product's own endpoint, so the token state under test
    // is the server's, not the UI's.
    const accepted = await studentPage.request.post('/api/v1/organization/invites/accept', {
      data: { token },
    });
    expect(accepted.status(), await accepted.text()).toBe(200);

    await studentPage.goto(`/setup?intent=join&token=${encodeURIComponent(token)}`);
    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(studentPage.locator('#setup-invite-code')).toHaveCount(0);
    await expect(studentPage.getByRole('button', { name: t('Setup.join.submit') })).toHaveCount(0);
    await expect(studentPage.getByText(t('Setup.join.already_used'))).toHaveCount(0);
    await expect(studentPage).toHaveURL(/\/setup$/);

    // The answer is the token's, so a reload resolves it again, not from cache.
    await studentPage.reload();
    await expect(
      studentPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    await expect(studentPage.locator('#setup-invite-code')).toHaveCount(0);

    expect(await claimedAccountType(studentPage.request)).toBe('student');

    await student.close();
  });

  test('a spent invitation shows a bounded message instead of the join step', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const ownerEmail = `e2e+${tag}+spent-owner@test.local`;
    const strangerEmail = `e2e+${tag}+spent-stranger@test.local`;
    await createAccount(ownerEmail, 'student');
    await createAccount(strangerEmail, 'student');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, ownerEmail, tenant.roleIds.member);

    // Spend the token with the address it names, so the second accept cannot be
    // recovered as "already a member" by the caller who tries it again.
    const owner = await browser.newContext();
    const ownerPage = await owner.newPage();
    await signIn(ownerPage, ownerEmail);
    expect(await acceptInvitation(ownerPage, token)).toBe(200);
    await owner.close();

    const stranger = await browser.newContext();
    const strangerPage = await stranger.newPage();
    await signIn(strangerPage, strangerEmail);

    await strangerPage.goto(`/setup?intent=join&token=${encodeURIComponent(token)}`);
    await strangerPage.getByRole('button', { name: t('Setup.join.submit') }).click();

    await expect(strangerPage.getByRole('alert').first()).toContainText(
      t('Setup.join.already_used'),
    );
    await expect(
      strangerPage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toHaveCount(0);
    // The token stays in the field: a bounded failure is not a silent reset.
    await expect(strangerPage.locator('#setup-invite-code')).toHaveValue(token);

    await stranger.close();
  });

  /**
   * ADR-0016 §4.1/§4.5: an untyped caller carrying an invitation goes to the
   * join action with `persona: null`, and the accept writes the persona from the
   * invitation row. The person chooses nothing the invitation already knows, so
   * the type cards must not appear at any point of the flow.
   */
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

    // The link the invitation e-mail carries, not the intent URL: the handoff
    // must keep the token and reach the join step on its own.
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

  test('an untyped account joins a member invitation as the student it names', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+untyped-member@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.member);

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
      inviteePage.getByRole('button', { name: t('Setup.done.student_button') }),
    ).toBeVisible();

    expect(await claimedAccountType(inviteePage.request)).toBe('student');
    expect(await profileRow(inviteeId)).toMatchObject({
      account_type: 'student',
      personal_plan_key: 'free',
    });

    await invitee.close();
  });

  /**
   * ADR-0016 §4.5 and #1877: a persona picked on the type step is a local choice,
   * and an invitation names its own. On the clickable path — card, action step,
   * paste — the pick must not reach the accept as the persona, or a member
   * invitation would finalize as the picked educator.
   */
  test('a card picked before the paste loses to the persona the invitation names', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+picked-card@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.member);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    // The clickable path, not the intent URL: the type step, the educator card,
    // the join form under the action step, the code pasted by hand.
    await inviteePage.goto('/setup');
    await inviteePage.getByRole('button', { name: t('Setup.type.educator_title') }).click();
    await inviteePage.getByRole('button', { name: t('Setup.action.join_short') }).click();
    await inviteePage.locator('#setup-invite-code').fill(token);

    const response = inviteePage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    const finalized = await response;
    expect(finalized.status()).toBe(200);
    // The picked card stays local: the packet carries the token, not a persona.
    expect(finalized.request().postDataJSON()).not.toHaveProperty('accountType');

    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toBeVisible();
    // The invitation names a member: the Done screen is the student's, not the
    // educator's the card picked.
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

  /**
   * The other half of the same path (#1877): a class invitation names no
   * persona, so it types nobody. The refusal must come before any write, and the
   * code must stay usable — a spent token for a row nothing accepted is the
   * defect the invitee's body persona used to cause.
   */
  test('a class code pasted after a card pick is refused and stays unspent', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+picked-class@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);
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
    await signIn(inviteePage, inviteeEmail);

    await inviteePage.goto('/setup');
    await inviteePage.getByRole('button', { name: t('Setup.type.educator_title') }).click();
    await inviteePage.getByRole('button', { name: t('Setup.action.join_short') }).click();
    await inviteePage.locator('#setup-invite-code').fill(token);

    const response = inviteePage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(422);

    await expect(inviteePage.getByRole('alert').first()).toContainText(
      t('Setup.join.class_invite'),
    );
    await expect(inviteePage.locator('#setup-invite-code')).toHaveValue(token);
    await expect(
      inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') }),
    ).toHaveCount(0);

    // Nothing was written: the account is still untyped and the code unspent.
    expect(await profileRow(inviteeId)).toMatchObject({ account_type: null });
    const { data: unspent } = await db
      .from('invitations')
      .select('is_accepted')
      .eq('token', token)
      .single();
    expect(unspent?.is_accepted).toBe(false);

    await invitee.close();
  });

  /**
   * M1 — the step between Confirm and Done must never paint again. The handoff is
   * cleared before the first `await`, so the answer does not wait for two
   * refetches; holding the state read makes the old window impossible to miss.
   */
  test('Done replaces the join step before the state read lands', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+no-repaint@test.local`;
    await createAccount(inviteeEmail, 'educator');

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    await inviteePage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(inviteePage.locator('#setup-invite-code')).toHaveValue(token);

    // Installed after the page settled: the initial read already answered.
    await holdStateRead(inviteePage);

    const response = inviteePage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(200);

    const done = inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') });
    // Faster than the held read: the transition cannot be waiting on it.
    await expect(done).toBeVisible({ timeout: 1_500 });
    // The action card and the form are both gone, and stay gone.
    await expect(inviteePage.locator('button[aria-pressed]')).toHaveCount(0);
    await expect(inviteePage.locator('#setup-invite-code')).toHaveCount(0);
    await inviteePage.waitForTimeout(2_000);
    await expect(done).toBeVisible();
    await expect(inviteePage.locator('button[aria-pressed]')).toHaveCount(0);

    await invitee.close();
  });

  /**
   * M3 — a failed state read after the accept must not send the caller back to
   * the type step. The response carries the destination, which names the persona,
   * so the completion stands on its own.
   */
  test('a failed state read after the accept keeps the Done step', async ({
    page,
    browser,
  }, testInfo) => {
    const tenant = await seedInviteTenant(testInfo);
    const tag = Date.now().toString(36);
    const inviteeEmail = `e2e+${tag}+read-failed@test.local`;
    const inviteeId = await createUntypedAccount(inviteeEmail);

    await signIn(page, tenant.managerEmail, tenant.orgId);
    const token = await createOrgInvite(page, inviteeEmail, tenant.roleIds.teacher);

    const invitee = await browser.newContext();
    const inviteePage = await invitee.newPage();
    await signIn(inviteePage, inviteeEmail);

    await inviteePage.goto(`/join?token=${encodeURIComponent(token)}`);
    await expect(inviteePage.locator('#setup-invite-code')).toHaveValue(token);

    await failStateRead(inviteePage);

    const response = inviteePage.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        new URL(res.url()).pathname === '/api/v1/setup/finalize',
    );
    await inviteePage.getByRole('button', { name: t('Setup.join.submit') }).click();
    expect((await response).status()).toBe(200);

    const done = inviteePage.getByRole('heading', { level: 1, name: t('Setup.done.title') });
    await expect(done).toBeVisible();
    await expect(
      inviteePage.getByRole('button', { name: t('Setup.done.educator_button') }),
    ).toBeVisible();

    // Past the failed read and its retries: still Done, never the type step.
    await inviteePage.waitForTimeout(2_500);
    await expect(done).toBeVisible();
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
