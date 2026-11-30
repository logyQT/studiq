import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { mockAiChatEntitled, stubAiChat, t } from '#test/e2e/utils';

/**
 * The question an `ask_user` call carries (#1618): it renders as a card in the transcript, not
 * only inside the hidden tool row. The model is not involved: the chat endpoint is answered with
 * the frames a real turn would stream. `/tutor` is the session that asks one question per turn.
 */

const QUESTION = 'Which phase of mitosis comes first?';
const OPTIONS = [
  { label: 'Prophase', value: 'prophase' },
  { label: 'Telophase', value: 'telophase' },
];

const CALL = 'call-ask-user';

/** A turn whose only tool is `ask_user`, the way a tutor puts one question. */
const questionTurn = [
  { type: 'start' },
  { type: 'start-step' },
  {
    type: 'tool-input-available',
    toolCallId: CALL,
    toolName: 'ask_user',
    input: { question: QUESTION, options: OPTIONS },
  },
  {
    type: 'tool-output-available',
    toolCallId: CALL,
    output: { type: 'question', question: { id: 'q-1', question: QUESTION, options: OPTIONS } },
  },
  { type: 'finish-step' },
  { type: 'finish', finishReason: 'stop' },
];

test.describe('AI chat ask_user question (#1618)', () => {
  test('the question renders as a card and the tool row stays hidden', async ({ page }) => {
    await mockAiChatEntitled(page);
    await stubAiChat(page, questionTurn);
    await signIn(page, 'student');
    await page.goto('/app/ai');

    const input = page.getByPlaceholder(t('AiChatPage.input_placeholder'));
    await expect(input).toBeVisible();
    await input.fill('/tutor mitosis');
    await input.press('Enter');

    await expect(page.getByText(QUESTION)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Prophase' })).toBeVisible();
    // The learner answers with an option or in the composer, which stays available.
    await expect(input).toBeVisible();
    // Neither the running label nor the completed one of the hidden trace row is on the page.
    await expect(page.getByText(/Asking you a question|ask_user completed/)).toHaveCount(0);
  });
});
