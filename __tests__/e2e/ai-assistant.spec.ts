import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { asJson, json } from '#test/helpers/json';
import { mockAiChatEntitled, stubAiChat, t } from '#test/e2e/utils';

const PASSWORD = 'pass';
const TEACHER_EMAIL = 'teacher1@dev.local';
const STUDENT_EMAIL = 'student1@dev.local';
const MANAGER_EMAIL = 'manager@dev.local';

async function login(page: Page, email: string, landing: RegExp) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill(email);
  await page.getByLabel(t('LoginPage.password_label')).fill(PASSWORD);
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  // The landing chain (document → /dashboard → orgs/permissions → area) outlives
  // Playwright's 6 s default.
  await page.waitForURL(landing, { timeout: 15_000 });
}

/** Live entitlement, so the spec documents both states without hardcoding a seed. */
async function aiChatEntitled(page: Page): Promise<boolean> {
  const res = await page.request.get('/api/v1/me/entitlements');
  expect(res.status()).toBe(200);
  const { entitlements } = (await json<{ data: { entitlements: string[] } }>(res)).data;
  return entitlements.includes('ai.chat');
}

/**
 * The reported bug (#134): the teacher sidebar linked to `/edu/ai`, a route that did
 * not exist, so the catch-all rendered the 404 page. The route now exists and every
 * AI nav entry is gated on the `ai.chat` feature, exactly like the student entry.
 */
test.describe('AI assistant routes (#134)', () => {
  test('educator /edu/ai renders the AI page instead of the 404 page', async ({ page }) => {
    await login(page, TEACHER_EMAIL, /\/edu/);

    const response = await page.goto('/edu/ai');
    expect(response?.status()).toBe(200);

    if (await aiChatEntitled(page)) {
      // Greeting/composer only exist on the AI page; the 404 page shows neither.
      await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toBeVisible();
      await expect(page.getByText(t('AiChatPage.suggestion_2'))).toBeVisible();
    } else {
      // #375: not entitled → the plan gate, never the 404 page.
      await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
      await expect(page.getByText(t('AiChatPage.locked_desc'))).toBeVisible();
      await expect(page.getByRole('button', { name: t('AiChatPage.locked_cta') })).toBeVisible();
      await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toHaveCount(0);
      await expect(page.getByText(t('AiChatPage.suggestion_2'))).toHaveCount(0);
    }
  });

  test('"Nowa rozmowa" / "Wyczyść czat" reset the conversation to the greeting (#378)', async ({
    page,
  }) => {
    await mockAiChatEntitled(page);
    // Each test owns a seeded tenant, so the reset flow cannot be disturbed by
    // another spec mutating the shared dev account.
    await signIn(page, 'teacher');
    await page.goto('/edu/ai');

    const fresh = page.getByRole('button', { name: t('AiChatPage.new_chat') });
    const clear = page.getByRole('button', { name: t('AiChatPage.clear_chat') });
    const chip = page.getByRole('button', { name: t('AiChatPage.suggestion_2') });
    const greeting = page.getByText(t('AiChatPage.greeting_suffix'));

    // Both controls live outside the `isActive` branch, so a new conversation
    // already shows them — resetting must never unmount the next control.
    await expect(fresh).toBeVisible();
    await expect(clear).toBeVisible();

    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(greeting).toHaveCount(0);

    // STU-47 step 3, literally: „Nowa rozmowa”, then „Wyczyść czat”, in that order.
    await fresh.click();
    await expect(greeting).toBeVisible();
    await expect(chip).toBeVisible();
    await expect(fresh).toBeVisible();
    await expect(clear).toBeVisible();

    await clear.click();
    await expect(greeting).toBeVisible();
    await expect(chip).toBeVisible();

    // The same reset from an active conversation, via the second control.
    await chip.click();
    await expect(chip).toHaveCount(0);
    await clear.click();
    await expect(greeting).toBeVisible();
    await expect(chip).toBeVisible();
  });

  /**
   * STU-47 step 3 also holds a response („Zatrzymaj”, then „Nowa rozmowa”). The SDK
   * cannot stream an SSE body through Playwright, so the request is held before any
   * byte arrives: the chat sits at `submitted`, the other half of the same abort
   * branch that `stop()` („Zatrzymaj”) uses. Resetting must abort it, not leave an
   * orphaned answer to land in the fresh transcript.
   */
  test('resetting while a response is in flight aborts the request (#378)', async ({ page }) => {
    await mockAiChatEntitled(page);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let chatRequested = false;
    const failed: string[] = [];
    page.on('requestfailed', (r) => {
      if (r.url().endsWith('/api/v1/ai/chat')) failed.push(r.failure()?.errorText ?? 'unknown');
    });
    await page.route('**/api/v1/ai/chat', async (route) => {
      chatRequested = true;
      await gate;
      // The browser may already have aborted this request via `stop()`.
      await route.abort().catch(() => {});
    });

    const fresh = page.getByRole('button', { name: t('AiChatPage.new_chat') });
    const clear = page.getByRole('button', { name: t('AiChatPage.clear_chat') });
    const chip = page.getByRole('button', { name: t('AiChatPage.suggestion_2') });
    const greeting = page.getByText(t('AiChatPage.greeting_suffix'));

    try {
      await signIn(page, 'teacher');
      await page.goto('/edu/ai');

      await page
        .getByPlaceholder(t('AiChatPage.input_placeholder'))
        .fill('Notatka do podsumowania');
      await page.getByRole('button', { name: t('A11y.send_message') }).click();

      // The request is in flight (status `submitted`) and never answered on purpose.
      await expect.poll(() => chatRequested).toBe(true);

      await fresh.click();

      await expect.poll(() => failed.length).toBe(1);
      await expect(greeting).toBeVisible();
      await expect(chip).toBeVisible();
      await expect(fresh).toBeVisible();
      await expect(clear).toBeVisible();
    } finally {
      // Let the held route handler settle even if an assertion threw first.
      release();
    }
  });

  test('educator sidebar shows the AI entry only when ai.chat is entitled', async ({ page }) => {
    await login(page, TEACHER_EMAIL, /\/edu/);

    // Derive the expectation from the live entitlement instead of the seed, so the
    // test stays valid whether or not the fixture account has ai.chat.
    const entitlementsResponse = await page.request.get('/api/v1/me/entitlements');
    expect(entitlementsResponse.status()).toBe(200);
    const { entitlements } = (
      await json<{ data: { entitlements: string[] } }>(entitlementsResponse)
    ).data;

    const aiNav = page.getByRole('link', { name: t('DashboardLayout.ai_chat') });
    if (entitlements.includes('ai.chat')) {
      await expect(aiNav).toHaveCount(1);
      await aiNav.click();
      await page.waitForURL(/\/edu\/ai$/);
    } else {
      await expect(aiNav).toHaveCount(0);
    }
  });

  test('manager sidebar does not advertise the manager AI route', async ({ page }) => {
    await login(page, MANAGER_EMAIL, /\/manage/);

    await expect(
      page.getByRole('link', { name: t('DashboardLayout.manage_overview') }),
    ).toBeVisible();
    // The `/api/v1/ai/*` routes are gated on the `ai.chat` entitlement, not the
    // account type (ADR-0015 §7), and this seed manager resolves none (org
    // `launch`, personal `solo`), so the entry that pointed at the
    // never-existing `/manage/ai` is gone rather than dead.
    await expect(page.locator('a[href="/manage/ai"]')).toHaveCount(0);
  });
});

/**
 * #1214: the local chip pair ("Create flashcards") answers without the model, and the exchange it
 * writes locally is what gives the next message its task. The follow-up request must carry both
 * the chip and the canned question, or the model receives one word with nothing that says what it
 * is for.
 */
test.describe('AI assistant greeting chips (#1214)', () => {
  test('a local chip answers with no model call and keeps its turn in the next request', async ({
    page,
  }) => {
    await mockAiChatEntitled(page);
    const bodies = await stubAiChat(page, [
      { type: 'text-start', id: 'txt-0' },
      { type: 'text-delta', id: 'txt-0', delta: 'A stubbed answer.' },
      { type: 'text-end', id: 'txt-0' },
    ]);
    await signIn(page, 'student');
    await page.goto('/app/ai');

    await page.getByRole('button', { name: t('AiChatPage.suggestion_2') }).click();

    // The count comes first: a chip wired to the model would otherwise fail as an ambiguous
    // locator ("the line appears twice") and hide the real cause.
    expect(bodies).toHaveLength(0);
    await expect(page.getByText(t('AiChatPage.cta_response_flashcards'))).toBeVisible();

    await page.getByPlaceholder(t('AiChatPage.input_placeholder')).fill('fotosynteza');
    await page.getByRole('button', { name: t('A11y.send_message') }).click();

    await expect.poll(() => bodies.length).toBe(1);

    const body = asJson<{
      messages: { role: string; parts: { type: string; text?: string }[] }[];
    }>(bodies[0]);
    const transcript = body.messages.map((message) => ({
      role: message.role,
      text: message.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text ?? '')
        .join(''),
    }));
    // `t()` matches either locale, so the roles carry the structure and each text carries the
    // copy: the chip, the canned answer, then the user's own word.
    expect(transcript.map((message) => message.role)).toEqual(['user', 'assistant', 'user']);
    expect(transcript[0]?.text).toMatch(t('AiChatPage.suggestion_2'));
    expect(transcript[1]?.text).toMatch(t('AiChatPage.cta_response_flashcards'));
    expect(transcript[2]?.text).toBe('fotosynteza');
  });
});

/**
 * #375: a Base-plan account reaches `/app/ai` directly (no sidebar entry), the old
 * page rendered an enabled composer and `POST /api/v1/ai/chat` answered 429 with no
 * feedback. The page must show the plan gate and must not spend an AI request.
 */
test.describe('AI assistant plan gate (#375)', () => {
  test('base-plan student sees the locked state, not a silent 429', async ({ page }) => {
    await login(page, STUDENT_EMAIL, /\/app/);
    // Seed fixture: personal `free`, active org WSB Merito (`launch`) → no ai.chat.
    expect(await aiChatEntitled(page), 'fixture account must not have ai.chat').toBe(false);

    const aiRequests: string[] = [];
    page.on('request', (r) => {
      const url = r.url();
      // `GET /api/v1/ai/byok` is the auth-only BYOK capability probe: it reads
      // `APP_ENV` and the account flag, and spends no AI request. Every other
      // `/api/v1/ai/` call is a paid surface, so those must still stay absent.
      if (url.includes('/api/v1/ai/') && !url.includes('/api/v1/ai/byok')) aiRequests.push(url);
    });

    const response = await page.goto('/app/ai');
    expect(response?.status()).toBe(200);

    await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
    await expect(page.getByText(t('AiChatPage.locked_desc'))).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    await expect(page.getByText(t('AiChatPage.disclaimer'))).toHaveCount(0);
    await expect(page.getByText(t('AiChatPage.suggestion_2'))).toHaveCount(0);
    // No `/api/v1/ai/usage` and, above all, no `POST /api/v1/ai/chat`.
    expect(aiRequests).toEqual([]);

    await page.getByRole('button', { name: t('AiChatPage.locked_cta') }).click();
    await page.waitForURL(/\/pricing$/);
  });
});

/**
 * #386: the deck toolbar linked to `/app/ai?deckId=…`, but nothing read the
 * parameter, so the chat could only save generated cards into a brand-new deck.
 * The chat now shows the target deck and saves into it.
 */
test.describe('AI assistant deck context (#386)', () => {
  const STUDENT_DECK_ID = '00000000-0000-4000-8006-000000000003';
  const STUDENT_DECK_NAME = 'O1S1';
  const TEACHER_DECK_ID = '00000000-0000-4000-8006-000000000001';
  const TEACHER_DECK_NAME = 'O1G1T1';

  test('student opening the chat with ?deckId shows the target deck', async ({ page }) => {
    await login(page, STUDENT_EMAIL, /\/app/);

    await page.goto(`/app/ai?deckId=${STUDENT_DECK_ID}`);

    if (!(await aiChatEntitled(page))) {
      // #375: the plan gate wins even with a valid deck id; no deck target, no composer.
      await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
      await expect(page.getByText(t('AiChatPage.deck_context_target'))).toHaveCount(0);
      await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toHaveCount(0);
      return;
    }

    await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toBeVisible();
    await expect(page.getByText(t('AiChatPage.deck_context_target'))).toBeVisible();
    await expect(page.getByText(STUDENT_DECK_NAME, { exact: true })).toBeVisible();
  });

  test('student can drop the deck target and fall back to a new deck', async ({ page }) => {
    await login(page, STUDENT_EMAIL, /\/app/);

    await page.goto(`/app/ai?deckId=${STUDENT_DECK_ID}`);

    if (!(await aiChatEntitled(page))) {
      // #375: the lock replaces the deck bar, so there is nothing to drop.
      await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
      await expect(
        page.getByRole('button', { name: t('AiChatPage.deck_context_new') }),
      ).toHaveCount(0);
      return;
    }

    await page.getByRole('button', { name: t('AiChatPage.deck_context_new') }).click();

    await page.waitForURL(/\/app\/ai$/);
    await expect(page.getByText(t('AiChatPage.deck_context_target'))).toHaveCount(0);
    await expect(page.getByText(STUDENT_DECK_NAME, { exact: true })).toHaveCount(0);
  });

  test('educator opening /edu/ai with ?deckId is not bounced and shows the deck', async ({
    page,
  }) => {
    await login(page, TEACHER_EMAIL, /\/edu/);

    await page.goto(`/edu/ai?deckId=${TEACHER_DECK_ID}`);

    if (!(await aiChatEntitled(page))) {
      // #375: the route still resolves (not bounced) but renders the plan gate.
      await expect(page).toHaveURL(new RegExp(`/edu/ai\\?deckId=${TEACHER_DECK_ID}$`));
      await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
      await expect(page.getByText(t('AiChatPage.deck_context_target'))).toHaveCount(0);
      await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toHaveCount(0);
      return;
    }

    await expect(page.getByPlaceholder(t('AiChatPage.input_placeholder'))).toBeVisible();
    await expect(page.getByText(t('AiChatPage.deck_context_target'))).toBeVisible();
    await expect(page.getByText(TEACHER_DECK_NAME, { exact: true })).toBeVisible();
  });

  test('deck toolbar keeps the dashboard and forwards deckId', async ({ page }) => {
    await login(page, STUDENT_EMAIL, /\/app/);

    const entitlementsResponse = await page.request.get('/api/v1/me/entitlements');
    expect(entitlementsResponse.status()).toBe(200);
    const { entitlements } = (
      await json<{ data: { entitlements: string[] } }>(entitlementsResponse)
    ).data;
    test.skip(
      !entitlements.includes('ai.chat'),
      'ai.chat is not entitled for this fixture account',
    );

    await page.goto(`/app/flashcards/${STUDENT_DECK_ID}`);
    await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.generate') }).click();

    await page.waitForURL(new RegExp(`/app/ai\\?deckId=${STUDENT_DECK_ID}$`));
    await expect(page.getByText(t('AiChatPage.deck_context_target'))).toBeVisible();
  });

  test('educator deck toolbar links to /edu/ai instead of /app/ai', async ({ page }) => {
    await login(page, TEACHER_EMAIL, /\/edu/);

    const entitlementsResponse = await page.request.get('/api/v1/me/entitlements');
    expect(entitlementsResponse.status()).toBe(200);
    const { entitlements } = (
      await json<{ data: { entitlements: string[] } }>(entitlementsResponse)
    ).data;
    test.skip(
      !entitlements.includes('ai.chat'),
      'ai.chat is not entitled for this fixture account',
    );

    await page.goto(`/edu/flashcards/${TEACHER_DECK_ID}`);
    await page.getByRole('button', { name: t('EduDeckViewPage.generate') }).click();

    await page.waitForURL(new RegExp(`/edu/ai\\?deckId=${TEACHER_DECK_ID}$`));
    await expect(page.getByText(t('AiChatPage.deck_context_target'))).toBeVisible();
  });
});
