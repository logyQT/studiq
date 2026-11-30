import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { mockAiChatEntitled, stubAiChat, t } from '#test/e2e/utils';

/**
 * The `evaluate_quality` row in the transcript (#1149): a graded answer that did not pass must not
 * carry the green tick of a call that succeeded. The model is not involved: the chat endpoint is
 * answered with the frames a real turn would stream; what the tool returns for a given answer is
 * covered by `__tests__/unit/agents/tools/evaluate-quality.test.ts`.
 */

function gradedTurn(callId: string, output: { passed: boolean; verdict: string }) {
  return [
    { type: 'start' },
    { type: 'start-step' },
    {
      type: 'tool-input-available',
      toolCallId: callId,
      toolName: 'evaluate_quality',
      input: { question: 'Capital of Poland?', userAnswer: 'x' },
    },
    { type: 'tool-output-available', toolCallId: callId, output },
    { type: 'finish-step' },
    { type: 'finish', finishReason: 'stop' },
  ];
}

async function ask(page: Page, text: string) {
  await signIn(page, 'student');
  await page.goto('/app/ai');
  const input = page.getByPlaceholder(t('AiChatPage.input_placeholder'));
  await input.fill(text);
  await input.press('Enter');
}

test.describe('AI chat graded answer row (#1149)', () => {
  test('an answer that did not pass keeps its label and loses the green tick', async ({ page }) => {
    await mockAiChatEntitled(page);
    await stubAiChat(page, gradedTurn('call-empty', { passed: false, verdict: 'empty' }));
    await ask(page, 'My answer');

    const row = page.getByRole('button', { name: /Answer graded: empty/ });
    await expect(row).toBeVisible();
    await expect(row.locator('svg.text-destructive')).toHaveCount(1);
    await expect(row.locator('svg.text-green-600')).toHaveCount(0);
  });

  test('a correct answer keeps the green tick', async ({ page }) => {
    await mockAiChatEntitled(page);
    await stubAiChat(page, gradedTurn('call-ok', { passed: true, verdict: 'correct' }));
    await ask(page, 'Warsaw');

    const row = page.getByRole('button', { name: /Answer graded: correct/ });
    await expect(row.locator('svg.text-green-600')).toHaveCount(1);
    await expect(row.locator('svg.text-destructive')).toHaveCount(0);
  });
});
