import { expect, type Page, test } from '@playwright/test';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

// The Markdown editor lives in CreateCardDialog (opened from the deck view), not on a
// dedicated /new page. There is deliberately no Edit/Preview toggle: the textareas and a
// live Markdown preview render side by side (see issue #333 / design for STU-21 step 3).

async function login(page: Page) {
  await page.goto('/login');
  await page.getByLabel(t('LoginPage.email_label')).fill('student1@dev.local');
  await page.getByLabel(t('LoginPage.password_label')).fill('pass');
  await page.getByRole('button', { name: t('LoginPage.login_button') }).click();
  // The landing chain (document → /dashboard → orgs/permissions → area) outlives
  // Playwright's 6 s default.
  await page.waitForURL(/\/app/, { timeout: 15_000 });
}

async function openFlashcardDialog(page: Page) {
  await login(page);

  await page.goto('/app/flashcards');

  // Seeded personal deck of student1 (supabase/seeds/01_seed.sql).
  await page
    .locator('div', { has: page.getByText('O1S1', { exact: true }) })
    .getByRole('button', { name: t('AppFlashcardDecksPage.manage_deck') })
    .last()
    .click();
  await page.waitForURL(/\/app\/flashcards\/[^/]+$/);

  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const front = page.getByPlaceholder(t('FlashcardEditorComponent.front_placeholder'));
  const back = page.getByPlaceholder(t('FlashcardEditorComponent.back_placeholder'));
  await expect(front).toBeVisible();
  await expect(front).toHaveValue('');
  return { dialog, front, back };
}

test.describe('Flashcard Editor', () => {
  test('bold button wraps selected text', async ({ page }) => {
    const { front } = await openFlashcardDialog(page);

    await front.fill('hello world');
    await front.selectText();
    await page.getByRole('button', { name: t('FlashcardEditorComponent.toolbar_bold') }).click();
    await expect(front).toHaveValue('**hello world**');
  });

  test('live preview renders Markdown next to the still-visible editor', async ({ page }) => {
    const { dialog, front } = await openFlashcardDialog(page);

    await front.fill('**bold** and *italic*');

    await expect(dialog.locator('strong')).toHaveText('bold');
    await expect(dialog.locator('em')).toHaveText('italic');
    // No mode switch: the editor stays visible while the preview renders.
    await expect(front).toBeVisible();

    await expect(
      dialog.getByRole('button', { name: /^(Edytuj|Podgląd|Edit|Preview)$/i }),
    ).toHaveCount(0);
  });

  test('creating a flashcard saves and closes the dialog', async ({ page }) => {
    const { dialog, front, back } = await openFlashcardDialog(page);

    const question = `E2E question ${Date.now()}`;
    await front.fill(question);
    await back.fill('Test answer');

    const created = page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v1/flashcards',
    );
    await dialog.getByRole('button', { name: t('AppFlashcardDeckViewPage.create') }).click();
    const response = await created;
    const payload = await json<{ data?: { id?: string } } | null>(response);
    const id = payload?.data?.id;

    try {
      expect(response.status()).toBe(201);
      expect(id, 'create response must carry the new card id').toBeTruthy();
      await expect(dialog).toBeHidden();
      await expect(page.getByText(question).filter({ visible: true }).first()).toBeVisible();
    } finally {
      // Keep the seeded O1S1 deck below Base's max_flashcards (100) on long-lived QA envs.
      if (id) {
        const cleanup = await page.request.delete(
          `${new URL(page.url()).origin}/api/v1/flashcards/${id}`,
        );
        expect(cleanup.ok()).toBeTruthy();
      }
    }
  });
});
