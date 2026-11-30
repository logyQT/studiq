import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { mockAiChatEntitled, stubAiChat, t } from '#test/e2e/utils';

/**
 * Attaching a file to the AI chat (#1153): what the composer offers, what a sent attachment looks
 * like in the transcript and on the wire, and what a refused one does. The upload endpoint is
 * stubbed here (its validation is covered by `__tests__/integration/ai-material-upload.test.ts`,
 * and the seeded accounts hold no AI licence for the real one), and so is the model.
 */

const MATERIAL = 'Mitosis has four phases: prophase, metaphase, anaphase and telophase.';

async function openChat(page: Page) {
  await mockAiChatEntitled(page);
  await signIn(page, 'student');
  await page.goto('/app/ai');
  const input = page.getByPlaceholder(t('AiChatPage.input_placeholder'));
  await expect(input).toBeVisible();
  return input;
}

const stubChat = (page: Page) =>
  stubAiChat(page, [
    { type: 'start' },
    { type: 'start-step' },
    { type: 'text-start', id: 'txt-0' },
    { type: 'text-delta', id: 'txt-0', delta: 'A stubbed answer.' },
    { type: 'text-end', id: 'txt-0' },
    { type: 'finish-step' },
    { type: 'finish', finishReason: 'stop' },
  ]);

const attach = (page: Page, name: string) =>
  page.locator('input[type="file"]').setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(MATERIAL),
  });

test.describe('AI chat attachments (#1153)', () => {
  test('the picker offers only the types the server can read', async ({ page }) => {
    await openChat(page);

    const accept = await page.locator('input[type="file"]').getAttribute('accept');
    expect(accept?.split(',').toSorted()).toEqual(['.markdown', '.md', '.txt']);
  });

  test('a sent attachment reaches the model as a second part, and the bubble shows the file, not its text', async ({
    page,
  }) => {
    const uploads: string[] = [];
    await page.route('**/api/v1/ai/material/upload', async (route) => {
      uploads.push(route.request().method());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { name: 'notes.txt', content: MATERIAL, length: MATERIAL.length },
        }),
      });
    });
    const bodies = await stubChat(page);
    const input = await openChat(page);

    await attach(page, 'notes.txt');
    await expect(page.getByText('notes.txt')).toBeVisible();
    await input.fill('Summarise this for me');
    await input.press('Enter');

    await expect(page.getByText('A stubbed answer.')).toBeVisible();
    expect(uploads).toEqual(['POST']);

    // On the wire: the user's own text and the material as two parts of one message.
    expect(bodies).toHaveLength(1);
    const sent = JSON.stringify(bodies[0]);
    expect(sent).toContain('Summarise this for me');
    expect(sent).toContain(MATERIAL);

    // In the transcript: the user's text and a file chip. The material itself stays out.
    await expect(page.getByText('Summarise this for me', { exact: true })).toBeVisible();
    await expect(page.getByText(MATERIAL)).toHaveCount(0);
    await expect(page.getByText('notes.txt')).toBeVisible();
  });

  test('a file the server refuses says why, keeps the attachment and gives the text back', async ({
    page,
  }) => {
    await page.route('**/api/v1/ai/material/upload', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: 'ERROR_UNPROCESSABLE_ENTITY',
          issues: { errors: [], properties: { file: { errors: ['MATERIAL_UNSUPPORTED_TYPE'] } } },
        }),
      }),
    );
    const bodies = await stubChat(page);
    const input = await openChat(page);

    await attach(page, 'photo.png');
    await input.fill('What is in this picture?');
    await input.press('Enter');

    await expect(page.getByText(t('AiChatPage.material_unsupported'))).toBeVisible();
    // Nothing went to the model, and nothing the user wrote was lost.
    expect(bodies).toHaveLength(0);
    await expect(input).toHaveValue('What is in this picture?');
    await expect(page.getByText('photo.png')).toBeVisible();
  });

  test('a file over the cap says so', async ({ page }) => {
    await page.route('**/api/v1/ai/material/upload', (route) =>
      route.fulfill({
        status: 413,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'ERROR_PAYLOAD_TOO_LARGE' }),
      }),
    );
    const input = await openChat(page);

    await attach(page, 'big.txt');
    await input.fill('Use this');
    await input.press('Enter');

    await expect(page.getByText(t('AiChatPage.material_too_large'))).toBeVisible();
  });
});
