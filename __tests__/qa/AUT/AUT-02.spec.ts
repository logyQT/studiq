import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { shortHash } from '#test/e2e/fixtures/ids';
import { json } from '#test/helpers/json';
import { waitForMailLinkMatch } from '#test/helpers/mailpit';
import { loadTenant } from '#test/qa/fixtures/tenant';
import { skipBrandedAuthTemplateTest } from '#test/helpers/stack-mode';

/**
 * AUT-02 — Rejestracja nauczyciela i managera.
 *
 * Both accounts are created by the test itself through `/register`, because a
 * registration case has by definition no pre-existing account. The case tenant is
 * still the isolated, deterministic one (`qa/cases/AUT-02.md` profile `bare`):
 *
 *   bun scripts/qa-tenant.ts AUT-02 --profile bare --fresh
 *
 * It contributes the run-suffixed `tenantKey`, from which the two fresh addresses
 * are derived (`qa+<shortHash>-educator@test.local`, `…-manager@…`). Sign-up
 * asks for name, e-mail and password only; activation proves the address and
 * leaves the account untyped, so `/setup` asks for the persona before the first
 * space is created (ADR-0016 §4.5, §4.6).
 *
 * Polish copy is asserted because the case quotes the Polish UI; the fixture pins
 * `NEXT_LOCALE=pl` so a locale cookie from an earlier case cannot change it.
 */

const CASE = 'AUT-02';
const APP_URL = process.env.QA_APP_URL ?? 'http://localhost:3010';
const HOST = new URL(APP_URL).hostname;
/** The case's own password (step 1/2). */
const PASSWORD = 'Haslo1234';
const CONFIRMATION_LINK = /https?:\/\/[^"'\s]+\/auth\/callback\?[^"'\s]+/;

const COPY = {
  createAccount: 'Utwórz konto',
  name: 'Imię I Nazwisko',
  email: 'Adres e-mail',
  password: 'Hasło',
  register: 'Zarejestruj się',
  signIn: 'Zaloguj się',
  successTitle: 'Konto zostało utworzone',
  successMessage: 'Link aktywacyjny został wysłany. Sprawdź swoją skrzynkę e-mail.',
  typeTitle: 'Wybierz, jak korzystasz ze StudiQ.',
  educatorCard: 'Prowadzę zajęcia',
  institutionCard: 'Zarządzam instytucją',
  actionTitle: 'Przygotuj swoją przestrzeń.',
  createEducator: 'Utwórz swoją przestrzeń',
  createManager: 'Utwórz przestrzeń',
} as const;

interface Registration {
  name: string;
  email: string;
}

function tenantTag(): string {
  return shortHash(loadTenant(CASE).key);
}

/** Step 1/2: fill `/register` as an anonymous visitor (no persona control). */
async function registerAccount(page: Page, registration: Registration): Promise<void> {
  await page.goto('/register');
  await expect(
    page.getByRole('heading', { level: 2, name: COPY.createAccount, exact: true }),
  ).toBeVisible();

  await page.getByLabel(COPY.name).fill(registration.name);
  await page.getByLabel(COPY.email).fill(registration.email);

  // ADR-0016 §4.5: sign-up asks for name, e-mail and password only. The persona
  // is chosen on the first-run screen, so the page carries no persona control.
  await expect(page.getByRole('combobox')).toHaveCount(0);

  await page.getByLabel(COPY.password).fill(PASSWORD);

  const submitted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/auth/register',
  );
  await page.getByRole('button', { name: COPY.register, exact: true }).click();

  const response = await submitted;
  expect(response.status(), 'POST /api/v1/auth/register').toBe(202);
  expect(await response.json()).toMatchObject({
    success: true,
    data: { message: 'SUCCESS_ACTIVATION_LINK_SENT' },
  });

  await expect(page.getByText(COPY.successTitle, { exact: true })).toBeVisible();
  await expect(page.getByText(COPY.successMessage, { exact: true })).toBeVisible();
}

/** Step 3: the emailed confirmation link, rebuilt against the app under test. */
async function confirmationPath(email: string): Promise<string> {
  const link = new URL(await waitForMailLinkMatch(email, CONFIRMATION_LINK, 60_000));
  const tokenHash = link.searchParams.get('token_hash');
  const type = link.searchParams.get('type') ?? 'signup';
  expect(tokenHash, 'token_hash in the confirmation link').toBeTruthy();
  expect(type, 'confirmation link type').toBe('signup');
  return `/auth/callback?token_hash=${encodeURIComponent(tokenHash!)}&type=${type}&next=/setup`;
}

/** A session-less context for the freshly registered user (one account per context). */
async function userContext(browser: Browser): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: APP_URL });
  await context.addCookies([{ name: 'NEXT_LOCALE', value: 'pl', domain: HOST, path: '/' }]);
  return context;
}

/** Log in through the form, exactly like the returning user in the case. */
async function signIn(page: Page, email: string, destination: RegExp): Promise<void> {
  await page.goto('/login');
  await page.getByLabel(COPY.email).fill(email);
  await page.getByLabel(COPY.password).fill(PASSWORD);

  const submitted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/auth/login',
  );
  await page.getByRole('button', { name: COPY.signIn, exact: true }).click();

  const response = await submitted;
  expect(response.status(), 'POST /api/v1/auth/login').toBe(200);
  await expect(page).toHaveURL(destination, { timeout: 20_000 });
}

/** Activation proves the address and leaves the account untyped (ADR-0016 §4.5). */
async function activateUntyped(userPage: Page, email: string): Promise<void> {
  await userPage.goto(await confirmationPath(email));
  await expect(userPage).toHaveURL(/\/setup$/, { timeout: 20_000 });

  const me = await json<{ data?: { user?: { email?: string; email_verified?: boolean } | null } }>(
    await userPage.request.get('/api/v1/auth/me'),
  );
  expect(me.data?.user?.email, 'the session belongs to the new address').toBe(email);

  // Untyped is fail-closed on the data API, and the first-run state says so.
  expect(
    (await userPage.request.get('/api/v1/me/orgs')).status(),
    'GET /api/v1/me/orgs for an untyped account',
  ).toBe(401);
  const state = await json<{ data?: { accountType: string | null } }>(
    await userPage.request.get('/api/v1/setup/state'),
  );
  expect(state.data?.accountType, 'registration names no persona').toBeNull();
}

/** The first-run screen offers the persona choice, which sign-up no longer asks. */
async function openTypeStep(userPage: Page): Promise<void> {
  await userPage.goto('/setup');
  await expect(userPage.getByRole('heading', { level: 1, name: COPY.typeTitle })).toBeVisible({
    timeout: 20_000,
  });
}

test('an educator registers, activates and chooses the educator persona on /setup', async ({
  page,
  browser,
}) => {
  skipBrandedAuthTemplateTest();
  test.setTimeout(120_000);

  const tenant = loadTenant(CASE);
  expect(tenant.profile, `${CASE} needs the bare (no-org) tenant profile`).toBe('bare');
  const email = `qa+${tenantTag()}-educator@test.local`;

  // --- Step 1: register the teacher account --------------------------------
  await registerAccount(page, { name: 'Test Nauczyciel', email });

  const context = await userContext(browser);
  try {
    const userPage = await context.newPage();

    // --- Step 2: activate, then choose the persona -------------------------
    await activateUntyped(userPage, email);
    await openTypeStep(userPage);

    await userPage.getByText(COPY.educatorCard, { exact: true }).click();
    await expect(userPage.getByRole('heading', { level: 1, name: COPY.actionTitle })).toBeVisible();
    // The staff action offers the educator's own space, not the manager's.
    await expect(userPage.getByText(COPY.createEducator, { exact: true })).toBeVisible();
    await expect(userPage.locator('html')).toHaveAttribute('lang', 'pl');

    // --- Step 3: log in on the activated account ---------------------------
    const logout = await userPage.request.post('/api/v1/auth/logout');
    expect(logout.ok(), 'POST /api/v1/auth/logout').toBe(true);
    await signIn(userPage, email, /\/setup$/);
    await openTypeStep(userPage);
  } finally {
    await context.close();
  }
});

test('a manager registers, activates and chooses the institution persona on /setup', async ({
  page,
  browser,
}) => {
  skipBrandedAuthTemplateTest();
  test.setTimeout(120_000);

  const tenant = loadTenant(CASE);
  expect(tenant.profile, `${CASE} needs the bare (no-org) tenant profile`).toBe('bare');
  const email = `qa+${tenantTag()}-manager@test.local`;

  // --- Step 1: register the manager account --------------------------------
  await registerAccount(page, { name: 'Test Manager', email });

  const context = await userContext(browser);
  try {
    const userPage = await context.newPage();

    // --- Step 2: activate, then choose the institution persona -------------
    await activateUntyped(userPage, email);
    await openTypeStep(userPage);

    await userPage.getByText(COPY.institutionCard, { exact: true }).click();
    await expect(userPage.getByRole('heading', { level: 1, name: COPY.actionTitle })).toBeVisible();
    // The manager's create card is the institution copy, not the educator's.
    await expect(userPage.getByText(COPY.createManager, { exact: true })).toBeVisible();
    await expect(userPage.locator('html')).toHaveAttribute('lang', 'pl');

    // --- Step 3: log in on the activated account ---------------------------
    const logout = await userPage.request.post('/api/v1/auth/logout');
    expect(logout.ok(), 'POST /api/v1/auth/logout').toBe(true);
    await signIn(userPage, email, /\/setup$/);
    await openTypeStep(userPage);
  } finally {
    await context.close();
  }
});
