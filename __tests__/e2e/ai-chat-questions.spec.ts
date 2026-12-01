import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { signIn } from '#test/e2e/fixtures/tenant';
import { json } from '#test/helpers/json';
import { mockAiChatEntitled, stubAiChat, t } from '#test/e2e/utils';

/**
 * Study questions in the AI chat (#658, #1157): what the assistant's `generate_questions` call looks
 * like in the transcript, discarding a question, practising the set as a quiz inside the chat, and
 * saving the kept ones into a bank through the real import endpoint. The model is not involved: the chat endpoint is answered by the spec with the
 * frames a real turn would stream, and what the tool returns for a given call is covered by
 * `__tests__/unit/agents/tools/`.
 */

const EXPLANATION =
  'Photosynthesis happens in the chloroplasts because they hold chlorophyll, the pigment that captures light energy and turns it into sugar.';

const QUESTIONS = [
  {
    type: 'mcq',
    content: 'Where does photosynthesis take place?',
    answers: [
      { content: 'Chloroplast', isCorrect: true },
      { content: 'Mitochondrion', isCorrect: false },
    ],
    explanation: EXPLANATION,
    topics: [],
  },
  {
    type: 'true_false',
    content: 'Plants release oxygen during photosynthesis.',
    answers: [
      { content: 'True', isCorrect: true },
      { content: 'False', isCorrect: false },
    ],
    explanation:
      'Water is split in the light reactions and the oxygen that is left over leaves the leaf through the stomata as a by-product of the process.',
    topics: [],
  },
  {
    type: 'open',
    content: 'Describe what the Calvin cycle produces.',
    modelAnswer: 'It fixes carbon dioxide into a three-carbon sugar that becomes glucose.',
    answers: [],
    topics: [],
  },
];

const CALL = 'call-questions';

/** A turn in which the assistant calls `generate_questions` and then says one sentence. */
const questionsTurn = [
  { type: 'start' },
  { type: 'start-step' },
  {
    type: 'tool-input-available',
    toolCallId: CALL,
    toolName: 'generate_questions',
    input: { task: 'photosynthesis quiz', questions: QUESTIONS },
  },
  {
    type: 'tool-output-available',
    toolCallId: CALL,
    output: { type: 'questions', questions: QUESTIONS, dropped: 1, issues: [] },
  },
  { type: 'finish-step' },
  { type: 'start-step' },
  { type: 'text-start', id: 'txt-0' },
  { type: 'text-delta', id: 'txt-0', delta: 'The questions are ready above.' },
  { type: 'text-end', id: 'txt-0' },
  { type: 'finish-step' },
  { type: 'finish', finishReason: 'stop' },
];

const SAVE = /Save \d+ questions?|Zapisz \d+ pytani\S*/i;
const SAVED = /Saved \d+ questions? to the bank|Zapisano \d+ pytani\S* w banku/i;

async function createBank(page: Page, name: string): Promise<string> {
  const response = await page.request.post('/api/v1/questions/banks', { data: { name } });
  expect(response.status()).toBe(201);
  return (await json<{ data: { id: string } }>(response)).data.id;
}

/** The questions the bank holds, read back through the API. */
async function bankQuestions(page: Page, bankId: string): Promise<string[]> {
  const response = await page.request.get(`/api/v1/questions?bankId=${bankId}`);
  expect(response.status()).toBe(200);
  return (await json<{ data: { content: string }[] }>(response)).data.map((q) => q.content);
}

/**
 * Opens the educator's chat, asks for questions and waits for the block the turn produces. A bank
 * named `bankName` is created first, so the block's bank list holds it from the start. The block
 * starts collapsed; `review` opens the list the spec then reads and edits.
 */
async function askForQuestions(page: Page, bankName?: string, review = true) {
  await mockAiChatEntitled(page);
  await stubAiChat(page, questionsTurn);
  await signIn(page, 'teacher');
  const bankId = bankName ? await createBank(page, bankName) : undefined;
  await page.goto('/edu/ai');

  const input = page.getByPlaceholder(t('AiChatPage.input_placeholder'));
  await expect(input).toBeVisible();
  await input.fill('Write a photosynthesis quiz');
  await input.press('Enter');

  const block = page.getByRole('region', { name: t('AiChatPage.questions_title') });
  await expect(block).toBeVisible();
  if (review) await block.getByRole('button', { name: t('AiChatPage.questions_review') }).click();
  return { block, bankId };
}

test.describe('AI chat study questions (#658)', () => {
  test('the questions render for review and the raw tool call stays out of the transcript', async ({
    page,
  }) => {
    const { block } = await askForQuestions(page);

    await expect(
      block.getByText('Where does photosynthesis take place?', { exact: true }),
    ).toBeVisible();
    await expect(block.getByText('Plants release oxygen during photosynthesis.')).toBeVisible();
    await expect(block.getByText('Describe what the Calvin cycle produces.')).toBeVisible();
    // The model answer of the open item and the explanation of a choice item both show.
    await expect(block.getByText(/fixes carbon dioxide into a three-carbon sugar/)).toBeVisible();
    await expect(block.getByText(/hold chlorophyll/)).toBeVisible();
    // The tool left one question out, and the block says so.
    await expect(block).toContainText(/1 question was|Pominięto 1 pytanie/);

    await expect(page.getByText('The questions are ready above.')).toBeVisible();
    await expect(page.getByText(/Wrote \d+ questions|generate_questions/)).toHaveCount(0);
    await expect(block).not.toContainText('AiChatPage.');
  });

  test('the kept questions are saved into the chosen bank, and nothing is written before', async ({
    page,
  }) => {
    const bankName = `AI questions ${Date.now()}`;
    const { block, bankId } = await askForQuestions(page, bankName);
    if (!bankId) throw new Error('the bank was not created');

    // Discard the true/false question: only the other two are saved.
    await block
      .getByRole('button', { name: t('AiChatPage.questions_discard') })
      .nth(1)
      .click();
    const save = block.getByRole('button', { name: SAVE });
    await expect(save).toContainText('2');
    await expect(save).toBeDisabled();

    await block.getByRole('combobox', { name: t('AiChatPage.questions_bank_label') }).click();
    await page.getByRole('option', { name: bankName }).click();
    await expect(save).toBeEnabled();

    // Reviewing and choosing wrote nothing.
    expect(await bankQuestions(page, bankId)).toEqual([]);

    await save.click();
    await expect(page.getByText(SAVED).first()).toBeVisible();
    await expect(
      page.getByRole('link', { name: t('AiChatPage.questions_open_bank') }),
    ).toBeVisible();

    expect((await bankQuestions(page, bankId)).toSorted()).toEqual([
      'Describe what the Calvin cycle produces.',
      'Where does photosynthesis take place?',
    ]);
  });

  test('the set runs as a quiz inside the chat: answer, score, try again, back to review', async ({
    page,
  }) => {
    const { block } = await askForQuestions(page, undefined, false);

    // Collapsed: the header and its two actions, none of the questions.
    await expect(block.getByText('Where does photosynthesis take place?')).toHaveCount(0);
    const practise = block.getByRole('button', { name: t('AiChatPage.questions_practise') });
    await practise.click();

    await expect(
      block.getByText('Where does photosynthesis take place?', { exact: true }),
    ).toBeVisible();
    await block.getByRole('radio', { name: 'Chloroplast' }).click();
    await block.getByRole('button', { name: t('AppQuizTakingPage.next') }).click();

    await block.getByRole('button', { name: 'True', exact: true }).click();
    await block.getByRole('button', { name: t('AppQuizTakingPage.next') }).click();

    await block
      .getByPlaceholder(t('AppQuizTakingPage.answer_placeholder'))
      .fill('Glucose from carbon dioxide');
    await block.getByRole('button', { name: t('AppQuizTakingPage.submit') }).click();

    // Both closed questions were right; the open one is never graded and shows its model answer.
    await expect(block.getByText(/Correct: 2 of 2|Poprawnie: 2 z 2/)).toBeVisible();
    await expect(block.getByText(t('AiChatPage.questions_practice_only'))).toBeVisible();
    await expect(block.getByText(/fixes carbon dioxide into a three-carbon sugar/)).toBeVisible();
    await expect(block.getByText('Glucose from carbon dioxide')).toBeVisible();

    // Try again starts over on the first question with nothing chosen.
    await block.getByRole('button', { name: t('AiChatPage.questions_try_again') }).click();
    await expect(
      block.getByText('Where does photosynthesis take place?', { exact: true }),
    ).toBeVisible();
    await expect(block.getByRole('radio', { name: 'Chloroplast' })).not.toBeChecked();

    // A run that ends in a wrong answer scores it, and the way back is the review list.
    await block.getByRole('radio', { name: 'Mitochondrion' }).click();
    await block.getByRole('button', { name: t('AppQuizTakingPage.next') }).click();
    await block.getByRole('button', { name: t('AppQuizTakingPage.next') }).click();
    await block.getByRole('button', { name: t('AppQuizTakingPage.submit') }).click();
    await expect(block.getByText(/Correct: 0 of 2|Poprawnie: 0 z 2/)).toBeVisible();

    await block.getByRole('button', { name: t('AiChatPage.questions_back_to_review') }).click();
    await expect(block.getByRole('button', { name: SAVE })).toBeVisible();
    await expect(
      block.getByRole('button', { name: t('AiChatPage.questions_discard') }).first(),
    ).toBeVisible();
  });

  test('practise stays visible with a reason when every question was discarded', async ({
    page,
  }) => {
    const { block } = await askForQuestions(page);
    const discard = block.getByRole('button', { name: t('AiChatPage.questions_discard') });
    for (let i = 0; i < 3; i += 1) await discard.first().click();

    const practise = block.getByRole('button', { name: t('AiChatPage.questions_practise') });
    await expect(practise).toHaveAttribute('aria-disabled', 'true');
    await practise.hover();
    await expect(page.getByRole('tooltip').first()).toContainText(
      t('AiChatPage.questions_practise_disabled'),
    );
    // aria-disabled blocks a normal click; the handler's own guard is what we assert.
    await practise.click({ force: true });
    await expect(block.getByRole('radio')).toHaveCount(0);
  });
});
