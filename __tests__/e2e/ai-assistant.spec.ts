import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';
import { mockAiChatEntitled, t } from '#test/e2e/utils';

const PASSWORD = 'pass';
const TEACHER_EMAIL = 'teacher1@dev.local';
const STUDENT_EMAIL = 'student1@dev.local';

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
      // `APP_ENV` and the account flag, and spends no AI request.
      if (url.includes('/api/v1/ai/') && !url.includes('/api/v1/ai/byok')) aiRequests.push(url);
    });

    const response = await page.goto('/app/ai');
    expect(response?.status()).toBe(200);

    await expect(page.getByText(t('AiChatPage.locked_title'))).toBeVisible();
    await expect(page.getByText(t('AiChatPage.locked_desc'))).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    await expect(page.getByText(t('AiChatPage.disclaimer'))).toHaveCount(0);
    await expect(page.getByText(t('AiChatPage.suggestion_2'))).toHaveCount(0);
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
});
