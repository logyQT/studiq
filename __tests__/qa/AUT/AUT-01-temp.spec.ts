import { expect, test } from '@playwright/test';
import { shortHash } from '#test/e2e/fixtures/ids';
import { json } from '#test/helpers/json';
import { waitForDefaultAuthPath } from '#test/helpers/mailpit';
import { loadTenant } from '#test/qa/fixtures/tenant';

// Temporary variant: only meaningful against a stack-mode Supabase.
test.skip(process.env.STUDIQ_STACK_MODE !== '1', 'temporary stack-mode variant');

/**
 * TEMPORARY: non-branded e-mail variant of AUT-01.
 *
 * Stack mode sends GoTrue's default confirmation link instead of the branded
 * `/auth/callback?token_hash=…` template. This copy rebuilds the app callback
 * from that default link so the flow is still exercised. Remove when stack mode
 * serves `content_path` templates (supabase/cli#7200).
 *
 * AUT-01 — student registration, happy path.
 *
 * The case registers a brand-new student, takes the activation link from the
 * mailbox, opens it and then logs in with the same credentials. Registration
 * creates the account under test, so the tenant is only a source of identity:
 *
 *   bun scripts/qa-tenant.ts AUT-01 --profile bare --role student --fresh
 *
 * The tenant's deterministic `key` (the same `tenantKey`/`shortHash` scheme as
 * the e2e fixtures) yields `qa+<shortHash>@test.local`, and `--fresh` guarantees
 * the address was never registered, so each independent run owns a new account
 * while staying reproducible. The tenant itself is `bare`/`student`: no
 * organization, no group. Sign-up writes no persona (ADR-0016 §4.5), so the
 * activated account is untyped and `/setup` is where the persona is chosen.
 *
 * Polish copy is asserted because the case quotes the Polish UI; the context
 * pins `NEXT_LOCALE=pl` so a locale cookie from another case cannot change the
 * strings. The spec writes no global admin setting, feature flag, plan or
 * singleton row, and reads only the mailbox address it owns.
 */

const CASE = 'AUT-01';
const APP_URL = process.env.QA_APP_URL ?? 'http://localhost:3010';
const HOST = new URL(APP_URL).hostname;
const NAME = 'Test Student';
const PASSWORD = 'Haslo1234';

const UI = {
  registerTitle: 'Utwórz konto',
  nameLabel: 'Imię i Nazwisko',
  emailLabel: 'Adres e-mail',
  passwordLabel: 'Hasło',
  registerButton: 'Zarejestruj się',
  successTitle: 'Konto zostało utworzone',
  activationSent: 'Link aktywacyjny został wysłany. Sprawdź swoją skrzynkę e-mail.',
  backToLogin: 'Przejdź do logowania',
  loginTitle: 'Witaj ponownie',
  loginButton: 'Zaloguj się',
} as const;

test.describe('AUT-01 — student registration', () => {
  test('registers, activates from the e-mail and reaches the first-run screen', async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the bare tenant profile`).toBe('bare');
    expect(tenant.role, `${CASE} needs a bare student`).toBe('student');
    expect(tenant.org, 'the bare tenant must not own an organization').toBeNull();
    expect(
      tenant.runSuffix,
      'seed with --fresh: the registered address must not exist yet',
    ).toBeTruthy();

    // Deterministic per run, never shared with another tenant (same helper the
    // invite flow uses for its brand-new address).
    const email = `qa+${shortHash(tenant.key)}@test.local`;

    // No stored session and the Polish UI the case describes.
    await page
      .context()
      .addCookies([{ name: 'NEXT_LOCALE', value: 'pl', domain: HOST, path: '/' }]);

    // --- Step 1: open /register -----------------------------------------
    await page.goto('/register');
    await expect(page.getByText(UI.registerTitle, { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/register$/);

    // --- Step 2: name, e-mail, password ---------------------------------
    const nameInput = page.getByLabel(UI.nameLabel, { exact: true });
    const emailInput = page.getByLabel(UI.emailLabel, { exact: true });
    const passwordInput = page.getByLabel(UI.passwordLabel, { exact: true });

    await expect(nameInput).toBeEditable();
    await nameInput.fill(NAME);
    await emailInput.fill(email);
    await passwordInput.fill(PASSWORD);
    await expect(nameInput).toHaveValue(NAME);
    await expect(emailInput).toHaveValue(email);

    // --- Step 3: submit (sign-up names no persona, ADR-0016 §4.5) -------
    await expect(page.getByRole('combobox')).toHaveCount(0);

    const registerResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/auth/register',
    );
    await page.getByRole('button', { name: UI.registerButton, exact: true }).click();
    const registered = await registerResponse;
    expect(registered.status(), 'POST /api/v1/auth/register').toBe(202);

    // Expected result 1: the activation card replaces the form.
    await expect(page.getByText(UI.successTitle, { exact: true })).toBeVisible();
    await expect(page.getByText(UI.activationSent, { exact: true })).toBeVisible();
    await expect(nameInput).toHaveCount(0);
    const backToLogin = page.getByRole('link', { name: UI.backToLogin, exact: true });
    await expect(backToLogin).toBeVisible();
    await expect(backToLogin).toHaveAttribute('href', '/login');

    // Expected result 2: exactly one confirmation message with one link.
    const mail = await waitForDefaultAuthPath(email, 'signup', '/login', 60_000);
    expect(mail.messageCount, `exactly one message for ${email}`).toBe(1);
    expect(mail.tokenHash, 'token_hash in the confirmation link').toBeTruthy();
    expect(mail.type, 'confirmation link type').toBe('signup');

    // --- Step 4: open the activation link --------------------------------
    await page.goto(mail.path);

    // Expected result 3: the link proves the address and establishes a session
    // without an error. The account is untyped after sign-up (ADR-0016 §4.5), so
    // the persona is chosen on the first-run screen, not at registration.
    await expect(page).not.toHaveURL(/[?&]error=/);
    await page.waitForURL(/\/dashboard$/, { timeout: 20_000 });

    const meResponse = await page.request.get('/api/v1/auth/me');
    expect(meResponse.ok(), 'GET /api/v1/auth/me after activation').toBe(true);
    const me = await json<{ data?: { user?: { email?: string } | null } }>(meResponse);
    expect(me.data?.user?.email, 'the activated session belongs to the registered address').toBe(
      email,
    );

    // Untyped is a gated state: the data API stays fail-closed ...
    const orgsResponse = await page.request.get('/api/v1/me/orgs');
    expect(orgsResponse.status(), 'GET /api/v1/me/orgs for an untyped account').toBe(401);
    const setupState = await json<{ data?: { accountType: string | null } }>(
      await page.request.get('/api/v1/setup/state'),
    );
    expect(setupState.data?.accountType, 'no persona at sign-up').toBeNull();

    // ... and the first-run screen asks for it.
    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Wybierz, jak korzystasz ze StudiQ.' }),
    ).toBeVisible({ timeout: 20_000 });

    // --- Step 5: log in again with the step-2 credentials ----------------
    const logout = await page.request.post('/api/v1/auth/logout');
    expect(logout.ok(), 'POST /api/v1/auth/logout').toBe(true);

    await page.goto('/login');
    await expect(page.getByText(UI.loginTitle, { exact: true })).toBeVisible();
    await page.getByLabel(UI.emailLabel, { exact: true }).fill(email);
    await page.getByLabel(UI.passwordLabel, { exact: true }).fill(PASSWORD);
    const loginResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/auth/login',
    );
    await page.getByRole('button', { name: UI.loginButton, exact: true }).click();
    expect((await loginResponse).status(), 'POST /api/v1/auth/login').toBe(200);

    // Expected result 4: the credentials work again and the account is still
    // untyped, so `/setup` is the only first-run route.
    await page.goto('/setup');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Wybierz, jak korzystasz ze StudiQ.' }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/ERROR_/)).toHaveCount(0);
  });
});
