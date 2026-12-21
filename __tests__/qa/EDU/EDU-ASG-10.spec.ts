import { expect, test, type Page } from '@playwright/test';
import { json } from '#test/helpers/json';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';
import { FIXTURE_EXPLANATION, FIXTURE_MODEL_ANSWER } from '#test/helpers/question-text';

/**
 * EDU-ASG-10 — printing a quiz („quiz”) and its answer key.
 *
 * Case steps: open the quiz detail page, open the action menu („Więcej akcji: <quiz>”)
 * and select „Drukuj”; the print page is a settings step with five switches, a live
 * preview and the primary „Drukuj” button. Change settings, click „Drukuj” and check
 * the print view with name/class/date fields, points next to each question and the
 * answer key; use „Save as PDF” (emulated print media and `page.pdf()`) to confirm the
 * print layout.
 *
 * Tenant (deterministic, `content` profile, fresh run suffix per independent run):
 *
 *   bun scripts/qa-tenant.ts EDU-ASG-10 --fresh
 *
 * gives the org `qa-edu-asg-10-<suffix>` with a manager, an educator and a
 * student, plus the default group `G1`
 * (`tenantKey('qa/cases/EDU-ASG-10.md', 'EDU-ASG-10#<suffix>', 'qa-shared')` +
 * `tenantId` for every id). The tenant sits on the `hub` org plan and personal
 * `plus`, so the educator holds `quiz.templates` for the quiz fixture writes.
 * The case's legacy account (`teacher-classroom@dev.local`) is never used.
 * Nothing global is read or written: no admin setting, feature flag, platform
 * stat or singleton row.
 *
 * The case's prerequisite is built by the spec through the same API the product
 * uses: a personal bank with one multiple-choice, one true/false and one open
 * question, attached to a fresh quiz. Every assertion follows the ids returned
 * by those calls, so a re-run on the same tenant (CI seeds once and retries
 * against it) only adds quizzes the assertions do not depend on. Print settings
 * live in the browser's `localStorage` (`quiz-print-settings`), so each test
 * starts from an empty context and never inherits another case's settings.
 *
 * Acceptance points:
 * 1. The detail header has one top-level action, „Utwórz kartkówkę”; Edit, Print
 *    and Delete live in the menu named „Więcej akcji: <quiz>” (keyboard opens it,
 *    the items carry the menuitem role). Delete is withheld without
 *    `quiz.templates`; Print stays. There is no „Akcje” card and no
 *    „Drukuj pusty test”.
 * 2. Selecting „Drukuj” opens `/edu/quizzes/<id>/print`. Loading the page calls no
 *    `window.print()`. The page shows the five switches, the live preview and the
 *    primary „Drukuj” button; clicking „Drukuj” saves the settings first and then
 *    calls `window.print()`. The view shows the quiz title, description,
 *    „Razem: N punktów”, the „Imię i nazwisko:” / „Klasa:” / „Data:” lines, the
 *    numbered questions with „1 pkt”, choice bubbles, checkboxes, three answer
 *    lines for an open question and the answer key marked „(pytanie otwarte)”.
 * 3. A toggle saves immediately for the current quiz in `{ lastUsed, byQuiz }`;
 *    each quiz reloads its own entry and a quiz with no entry starts from
 *    `lastUsed`. Under print media the hint, the dashboard sidebar and the header
 *    disappear and the key starts on its own page (`break-before: page`); the
 *    saved PDF has the key on a separate page.
 * 4. A storage refusal keeps the in-memory choice, shows „Nie udało się zapisać
 *    ustawień na tym urządzeniu.” and claims no success.
 * 5. Both locales render the page copy (the English pass checks the menu, page
 *    heading, switches, hint and print button).
 * 6. The removed `/edu/quizzes/settings` and `/edu/assignments/settings` URLs render no
 *    print-settings page, and `/edu/assignments/<id>/print` renders the not-found screen.
 */

const CASE = 'EDU-ASG-10';
const STORAGE_KEY = 'quiz-print-settings';

/** How long a run may take: fixtures, a settings walk and a print pass. */
const RUN_TIMEOUT = 150_000;

/** Polish copy from `EduQuizDetailPage` / `EduQuizPrintPage` / `A11y` (pl.json). */
const PL = {
  createAssignment: 'Utwórz kartkówkę',
  edit: 'Edytuj',
  print: 'Drukuj',
  delete: 'Usuń',
  menuPrefix: 'Więcej akcji: ',
  actionsCard: 'Akcje',
  printBlankButton: 'Drukuj pusty test',
  settingsTitle: 'Ustawienia drukowania',
  printHint: 'Użyj Drukuj, Ctrl+P lub Cmd+P, aby zapisać podgląd jako PDF.',
  total: 'Razem: 3 punktów',
  name: 'Imię i nazwisko:',
  className: 'Klasa:',
  date: 'Data:',
  answerKey: 'Klucz odpowiedzi',
  openQuestion: '(pytanie otwarte)',
  points: '1 pkt',
  settingsSaveFailed: 'Nie udało się zapisać ustawień na tym urządzeniu.',
  settingsSaved: 'Ustawienia zapisane',
} as const;

/** English copy from `EduQuizDetailPage` / `EduQuizPrintPage` / `A11y` (en.json). */
const EN = {
  createAssignment: 'Create Assignment',
  edit: 'Edit',
  print: 'Print',
  delete: 'Delete',
  menuPrefix: 'More actions: ',
  settingsTitle: 'Print Settings',
  printHint: 'Use Print, Ctrl+P or Cmd+P to save the preview as a PDF.',
  answerKey: 'Answer Key',
} as const;

/** The switches on the print page, in the order the page renders them. */
const SWITCHES_PL = {
  name: 'Pole imienia i nazwiska',
  className: 'Pole klasy',
  date: 'Pole daty',
  points: 'Punkty za pytanie',
  answerKey: 'Klucz odpowiedzi',
} as const;

const SWITCHES_EN = {
  name: 'Student Name Field',
  className: 'Class Field',
  date: 'Date Field',
  points: 'Points Per Question',
  answerKey: 'Answer Key',
} as const;

const ALL_SETTINGS_ON = {
  showNameField: true,
  showClassField: true,
  showDateField: true,
  showPoints: true,
  includeAnswerKey: true,
};

const ALL_SETTINGS_OFF = {
  showNameField: false,
  showClassField: false,
  showDateField: false,
  showPoints: false,
  includeAnswerKey: false,
};

const DESCRIPTION = 'Sprawdzian wiadomości o Układzie Słonecznym';

/** Per-run suffix: unique titles keep two runs on the same tenant apart. */
const RUN_SUFFIX = process.env.QA_RUN_SUFFIX ?? Date.now().toString(36);

const QUIZZES_URL = '/api/v1/teacher/quizzes';
const BANKS_URL = '/api/v1/questions/banks';
const QUESTIONS_URL = '/api/v1/questions';

interface PrintQuiz {
  id: string;
  title: string;
  questions: {
    mcq: { content: string; answers: string[]; correct: string };
    trueFalse: { content: string; answers: string[]; correct: string };
    open: { content: string };
  };
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
}

async function postJson<T>(page: Page, url: string, data: unknown, status = 201): Promise<T> {
  const response = await page.request.post(url, { data });
  const body = await json<ApiEnvelope<T>>(response);
  expect(response.status(), `POST ${url} → ${response.status()} ${JSON.stringify(body)}`).toBe(
    status,
  );
  expect(body.success, `POST ${url} success flag`).toBe(true);
  return body.data;
}

async function getData<T>(page: Page, url: string): Promise<T> {
  const response = await page.request.get(url);
  const body = await json<ApiEnvelope<T>>(response);
  expect(response.status(), `GET ${url} → ${response.status()} ${JSON.stringify(body)}`).toBe(200);
  expect(body.success, `GET ${url} success flag`).toBe(true);
  return body.data;
}

/**
 * Found-or-created personal bank. The educator's plan caps question banks
 * (`max_question_banks`), so a CI retry against the same tenant must reuse the
 * bank this run already created instead of spending another slot.
 */
async function ensureBank(page: Page, name: string): Promise<{ id: string }> {
  const list = await getData<{ items: Array<{ id: string; name: string }> }>(
    page,
    `${BANKS_URL}?limit=100`,
  );
  const existing = list.items.find((bank) => bank.name === name);
  if (existing) return existing;
  return postJson<{ id: string }>(page, BANKS_URL, { name, visibility: 'personal' });
}

/**
 * Builds the case prerequisite: a bank with the three question types the print
 * view renders differently (bubbles, checkboxes, answer lines), attached to a
 * fresh quiz. Everything is addressed by the returned ids.
 *
 * The bank and its questions are reused within one run (same `RUN_SUFFIX`), so a
 * retry only adds a new quiz — it never hits the educator's question or bank
 * caps. The independent runs of the admission gate each seed a fresh tenant, so
 * they start from an empty quota.
 */
async function createQuizWithQuestions(page: Page, label: string): Promise<PrintQuiz> {
  const title = `Quiz wydruk ${label} ${RUN_SUFFIX}`;
  const bank = await ensureBank(page, `Bank wydruku EDU-ASG-10 ${RUN_SUFFIX}`);

  const mcq = {
    content: `Która planeta jest najbliżej Słońca? (${RUN_SUFFIX})`,
    answers: ['Merkury', 'Wenus'],
    correct: 'Merkury',
  };
  const trueFalse = {
    content: `Słońce jest gwiazdą. (${RUN_SUFFIX})`,
    answers: ['Prawda', 'Fałsz'],
    correct: 'Prawda',
  };
  const open = { content: `Opisz Układ Słoneczny. (${RUN_SUFFIX})` };

  const existingQuestions = await getData<Array<{ id: string; content: string }>>(
    page,
    `${QUESTIONS_URL}?bankId=${bank.id}`,
  );

  const questionIds: string[] = [];
  for (const question of [
    {
      type: 'mcq',
      explanation: FIXTURE_EXPLANATION,
      content: mcq.content,
      answers: mcq.answers.map((content, index) => ({
        content,
        isCorrect: content === mcq.correct,
        orderIndex: index,
      })),
    },
    {
      type: 'true_false',
      explanation: FIXTURE_EXPLANATION,
      content: trueFalse.content,
      answers: trueFalse.answers.map((content, index) => ({
        content,
        isCorrect: content === trueFalse.correct,
        orderIndex: index,
      })),
    },
    {
      type: 'open',
      content: open.content,
      modelAnswer: FIXTURE_MODEL_ANSWER,
      answers: [],
    },
  ]) {
    const existing = existingQuestions.find((row) => row.content === question.content);
    const created =
      existing ??
      (await postJson<{ id: string }>(page, QUESTIONS_URL, { bankId: bank.id, ...question }));
    questionIds.push(created.id);
  }

  const quiz = await postJson<{ id: string; name: string }>(page, QUIZZES_URL, {
    name: title,
    description: DESCRIPTION,
  });
  await postJson(page, `${QUIZZES_URL}/${quiz.id}/questions`, { questionIds }, 200);

  const detail = await getData<{ quiz_questions: unknown[] }>(page, `${QUIZZES_URL}/${quiz.id}`);
  expect(detail.quiz_questions, 'all three questions are attached').toHaveLength(3);

  return {
    id: quiz.id,
    title,
    questions: { mcq, trueFalse, open },
  };
}

/** A question block in the print view, addressed by its own content. */
function questionBlock(page: Page, content: string) {
  return page.locator('.question-block').filter({ hasText: content });
}

/**
 * Page count of a Chromium PDF. The generated file keeps the page-tree
 * `/Count` token uncompressed, so the head of the tree is visible in the bytes.
 * Used to prove the answer key really starts on its own page instead of trusting
 * the CSS rule alone (a scroll ancestor can suppress `break-before`, #194).
 */
function pdfPageCount(pdf: Buffer): number {
  const text = pdf.toString('latin1');
  const counts = [...text.matchAll(/\/Count\s+(\d+)/g)].map((match) => Number(match[1]));
  return counts.length > 0 ? Math.max(...counts) : 0;
}

/** The settings row that owns a switch, so a toggle is never picked by index. */
function settingsRow(page: Page, label: string) {
  return page.locator('div.flex.items-center.justify-between').filter({ hasText: label });
}

async function setSwitch(page: Page, label: string, on: boolean): Promise<void> {
  const row = settingsRow(page, label);
  await expect(row, `settings row “${label}” is unique`).toHaveCount(1);
  const toggle = row.getByRole('switch');
  await expect(toggle).toHaveAttribute('aria-checked', String(!on));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

async function expectSwitches(
  page: Page,
  labels: typeof SWITCHES_PL | typeof SWITCHES_EN,
  on: readonly string[],
): Promise<void> {
  for (const label of Object.values(labels)) {
    await expect(settingsRow(page, label).getByRole('switch'), `“${label}”`).toHaveAttribute(
      'aria-checked',
      String(on.includes(label)),
    );
  }
}

async function storedSettings(page: Page): Promise<unknown> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  }, STORAGE_KEY);
}

interface SwitchLog {
  seen: number;
  wrong: number;
}

declare global {
  interface Window {
    switchLog?: SwitchLog;
    printCallCount?: number;
  }
}

/**
 * Replaces `window.print` with a counter on every document load, so the spec can
 * prove the page does not print on load and prints once from the button.
 */
async function installPrintCounter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.printCallCount = 0;
    window.print = () => {
      window.printCallCount = (window.printCallCount ?? 0) + 1;
    };
  });
}

async function printCalls(page: Page): Promise<number> {
  return page.evaluate(() => window.printCallCount ?? 0);
}

/**
 * From the next load, records each moment when the DOM holds a visible switch that is on, or when a
 * visible switch changes from on. With all five settings saved as off, each one is a wrong value
 * (#852). This examines the DOM, not the painted pixels.
 */
async function watchSwitches(page: Page): Promise<() => Promise<SwitchLog | undefined>> {
  await page.addInitScript(() => {
    const log = { seen: 0, wrong: 0 };
    window.switchLog = log;
    const inspect = (element: Element) => {
      if (element.matches('.invisible')) return;
      log.seen += 1;
      if (element.getAttribute('aria-checked') === 'true') log.wrong += 1;
    };
    new MutationObserver((records) => {
      for (const { attributeName, oldValue, target, addedNodes, removedNodes } of records) {
        // A replaced switch is gone from the document by now; only the record still holds it.
        for (const node of [...addedNodes, ...removedNodes]) {
          if (!(node instanceof Element)) continue;
          if (node.matches('[role="switch"]')) inspect(node);
          for (const element of node.querySelectorAll('[role="switch"]')) inspect(element);
        }
        if (attributeName !== 'aria-checked' || oldValue !== 'true') continue;
        if (target instanceof Element && !target.matches('.invisible')) log.wrong += 1;
      }
      for (const element of document.querySelectorAll('[role="switch"]')) inspect(element);
    }).observe(document, {
      subtree: true,
      childList: true,
      attributeOldValue: true,
      attributeFilter: ['aria-checked', 'class'],
    });
  });
  return () => page.evaluate(() => window.switchLog);
}

/** Opens the quiz detail action menu with the keyboard and returns it. */
async function openQuizMenu(page: Page, quiz: PrintQuiz, menuPrefix: string) {
  const trigger = page.getByRole('button', {
    name: `${menuPrefix}${quiz.title}`,
    exact: true,
  });
  await expect(trigger, 'the menu trigger is named with the quiz title').toBeVisible();
  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu, 'the action menu opens from the keyboard').toBeVisible();
  return menu;
}

/** Opens the detail page, picks Print in the menu and waits for the settings step. */
async function openPrintView(
  page: Page,
  quiz: PrintQuiz,
  copy: { menuPrefix: string; print: string; settingsTitle: string },
  firstSwitchLabel: string,
) {
  await page.goto(`/edu/quizzes/${quiz.id}`);
  await expect(page.locator('h1')).toHaveText(quiz.title);
  const menu = await openQuizMenu(page, quiz, copy.menuPrefix);
  await menu.getByRole('menuitem', { name: copy.print, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/edu/quizzes/${quiz.id}/print$`));
  await expect(page.locator('h1')).toHaveText(quiz.title);
  await expect(page.getByRole('heading', { name: copy.settingsTitle })).toBeVisible();
  const firstSwitch = settingsRow(page, firstSwitchLabel).getByRole('switch');
  await expect(firstSwitch, 'saved settings are read before the switches appear').toBeVisible();
  await expect(firstSwitch).toBeEnabled();
}

/** The print view carries the fields, points and answer key for the current settings. */
async function expectPreviewAllOn(page: Page, quiz: PrintQuiz) {
  const { mcq, trueFalse, open } = quiz.questions;
  const preview = page.locator('.print-container');
  await expect(preview).toBeVisible();
  await expect(preview.getByText(DESCRIPTION, { exact: true })).toBeVisible();
  await expect(preview.getByText(PL.total, { exact: true })).toBeVisible();
  for (const label of [PL.name, PL.className, PL.date]) {
    await expect(preview.getByText(label, { exact: true }), `preview has “${label}”`).toBeVisible();
  }

  const blocks = preview.locator('.question-block');
  await expect(blocks).toHaveCount(3);
  for (const content of [mcq.content, trueFalse.content, open.content]) {
    const block = questionBlock(page, content);
    await expect(block, `question “${content}” is printed`).toHaveCount(1);
    await expect(block).toContainText(PL.points);
  }
  await expect(questionBlock(page, mcq.content).locator('.bubble'), 'mcq bubbles').toHaveCount(2);
  await expect(
    questionBlock(page, trueFalse.content).locator('.checkbox-box'),
    'true/false checkboxes',
  ).toHaveCount(2);
  await expect(
    questionBlock(page, open.content).locator('.answer-line'),
    'an open question gets three answer lines',
  ).toHaveCount(3);
  await expect(
    questionBlock(page, open.content).locator('.bubble, .checkbox-box'),
    'an open question offers no selectable answer',
  ).toHaveCount(0);

  const answerKey = preview.locator('.answer-key');
  await expect(answerKey.getByRole('heading', { name: PL.answerKey })).toBeVisible();
  const keyLines = answerKey.locator('p');
  await expect(keyLines).toHaveCount(3);
  await expect(keyLines.nth(0)).toHaveText(`1. ${mcq.correct}`);
  await expect(keyLines.nth(1)).toHaveText(`2. ${trueFalse.correct}`);
  await expect(keyLines.nth(2)).toHaveText(`3. ${PL.openQuestion}`);
}

test.describe('@case:EDU-ASG-10 @area:EDU @prio:P2 print a quiz and its answer key', () => {
  test('the menu opens the print page, the preview has the fields and the button prints', async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT);
    const tenant = loadTenant(CASE);
    expect(tenant.profile, `${CASE} needs the content tenant profile`).toBe('content');
    const educator = tenant.users.teacher;
    if (!tenant.org || !educator) {
      throw new Error(`${CASE} needs the content tenant profile (org and educator)`);
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await installPrintCounter(page);

    await loginAs(page, tenant, 'teacher', { locale: 'pl', waitFor: /\/edu(\/|$)/ });
    expect(new URL(page.url()).pathname, 'the educator lands on /edu').toBe('/edu');

    const quiz = await createQuizWithQuestions(page, 'podstawowy');

    // --- Step 1: the detail header and its one action menu -------------------
    await page.goto(`/edu/quizzes/${quiz.id}`);
    await expect(page.locator('h1')).toHaveText(quiz.title);

    const createLink = page.getByRole('link', { name: PL.createAssignment, exact: true });
    await expect(createLink, '„Utwórz kartkówkę” is the top-level action').toBeVisible();
    await expect(createLink).toHaveAttribute('href', `/edu/assignments/new?quizId=${quiz.id}`);
    await expect(
      page.getByRole('link', { name: PL.print, exact: true }),
      'the detail header has no print button',
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: PL.print, exact: true }),
      'the detail header has no print button',
    ).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: PL.actionsCard, exact: true }),
      'the detail page has no Actions card',
    ).toHaveCount(0);
    await expect(page.getByText(PL.printBlankButton), 'no Print Blank Test action').toHaveCount(0);

    const menu = await openQuizMenu(page, quiz, PL.menuPrefix);
    await expect(menu.getByRole('menuitem')).toHaveCount(3);
    expect(await menu.getByRole('menuitem').allTextContents()).toEqual([
      PL.edit,
      PL.print,
      PL.delete,
    ]);
    await menu.getByRole('menuitem', { name: PL.print, exact: true }).click();

    // --- Step 2: the print page is a settings step before printing -----------
    await expect(page).toHaveURL(new RegExp(`/edu/quizzes/${quiz.id}/print$`));
    await expect(page.locator('h1')).toHaveText(quiz.title);
    await expect(page.getByRole('heading', { name: PL.settingsTitle })).toBeVisible();
    await expect(page.getByText(PL.printHint, { exact: true })).toBeVisible();
    await expect(settingsRow(page, SWITCHES_PL.name).getByRole('switch')).toBeVisible();
    await expectSwitches(page, SWITCHES_PL, Object.values(SWITCHES_PL));

    // Loading the page must not open the print dialog.
    expect(await printCalls(page), 'loading the print page calls no window.print()').toBe(0);

    await expectPreviewAllOn(page, quiz);

    const printButton = page.getByRole('button', { name: PL.print, exact: true });
    await expect(printButton, 'the primary print button is enabled after the read').toBeEnabled();
    await printButton.click();
    await expect.poll(() => printCalls(page), 'the button calls window.print()').toBe(1);
    expect(
      await storedSettings(page),
      'clicking Print saves the current settings for this quiz and as last used',
    ).toEqual({
      lastUsed: ALL_SETTINGS_ON,
      byQuiz: { [quiz.id]: ALL_SETTINGS_ON },
    });

    // --- Step 3: print media and the saved PDF -------------------------------
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByText(PL.printHint, { exact: true })).toBeHidden();
    await expect(
      page.locator('[data-slot="sidebar"]'),
      'no dashboard sidebar in the printout',
    ).toBeHidden();
    await expect(page.locator('header'), 'no dashboard header in the printout').toBeHidden();
    const breakBefore = await page
      .locator('.answer-key')
      .evaluate((element) => getComputedStyle(element).breakBefore);
    expect(breakBefore, 'the answer key starts on a new printed page').toBe('page');

    const pdf = await page.pdf({ format: 'A4' });
    expect(pdf.subarray(0, 5).toString(), 'the print view saves as a PDF').toBe('%PDF-');
    expect(pdf.length, 'the saved PDF is not empty').toBeGreaterThan(1000);
    expect(
      pdfPageCount(pdf),
      'the saved PDF has the questions and a separate key page',
    ).toBeGreaterThan(1);
    await page.emulateMedia({ media: 'screen' });

    // --- The removed settings routes render no settings page ----------------
    for (const oldRoute of ['/edu/quizzes/settings', '/edu/assignments/settings']) {
      await page.goto(oldRoute);
      await expect(
        page.getByRole('heading', { name: PL.settingsTitle }),
        `${oldRoute} has no print-settings page`,
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Zapisz ustawienia', exact: true }),
        `${oldRoute} has no save-settings button`,
      ).toHaveCount(0);
      await expect(page.getByRole('switch'), `${oldRoute} has no print switches`).toHaveCount(0);
    }

    await page.goto(`/edu/assignments/${quiz.id}/print`);
    await expect(
      page.getByRole('heading', { name: '404', exact: true }),
      'the assignment print route no longer exists',
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: PL.settingsTitle })).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors during the walk').toEqual([]);
  });

  test('toggles save per quiz and a new quiz starts from the last used settings', async ({
    page,
  }) => {
    test.setTimeout(RUN_TIMEOUT);
    const tenant = loadTenant(CASE);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await loginAs(page, tenant, 'teacher', { locale: 'pl', waitFor: /\/edu(\/|$)/ });
    const quizA = await createQuizWithQuestions(page, 'ustawienia-a');
    const quizB = await createQuizWithQuestions(page, 'ustawienia-b');

    // --- Turn off every switch on quiz A; each toggle saves immediately -------
    await openPrintView(
      page,
      quizA,
      { menuPrefix: PL.menuPrefix, print: PL.print, settingsTitle: PL.settingsTitle },
      SWITCHES_PL.name,
    );
    await expectSwitches(page, SWITCHES_PL, Object.values(SWITCHES_PL));
    for (const label of Object.values(SWITCHES_PL)) {
      await setSwitch(page, label, false);
    }

    expect(await storedSettings(page), 'each toggle saved quiz A and lastUsed').toEqual({
      lastUsed: ALL_SETTINGS_OFF,
      byQuiz: { [quizA.id]: ALL_SETTINGS_OFF },
    });

    // The live preview drops every field the switches own; questions stay.
    await expect(page.locator('.print-container')).toBeVisible();
    for (const label of [PL.name, PL.className, PL.date]) {
      await expect(page.locator('.print-container').getByText(label, { exact: true })).toHaveCount(
        0,
      );
    }
    await expect(page.locator('.print-container').getByText(PL.points)).toHaveCount(0);
    await expect(page.locator('.answer-key')).toHaveCount(0);
    await expect(page.locator('.question-block')).toHaveCount(3);
    await expect(
      page.locator('.print-container').getByText(PL.total, { exact: true }),
    ).toBeVisible();

    // --- Reloading quiz A shows its saved switches, never the defaults -------
    await watchSwitches(page);
    await page.reload();
    await expectSwitches(page, SWITCHES_PL, []);
    const log = await page.evaluate(() => window.switchLog);
    expect(log?.seen, 'the observer saw the switches').toBeGreaterThan(0);
    expect(log?.wrong, 'moments with a wrong switch').toBe(0);

    // --- A new quiz with no entry starts from lastUsed (all off) --------------
    await page.goto(`/edu/quizzes/${quizB.id}/print`);
    await expect(page.locator('h1')).toHaveText(quizB.title);
    await expect(settingsRow(page, SWITCHES_PL.name).getByRole('switch')).toBeVisible();
    await expectSwitches(page, SWITCHES_PL, []);
    await expect(page.locator('.answer-key')).toHaveCount(0);

    // Its own change is saved under quiz B and updates lastUsed, leaving A alone.
    await setSwitch(page, SWITCHES_PL.date, true);
    const mixed = { ...ALL_SETTINGS_OFF, showDateField: true };
    expect(await storedSettings(page), 'quiz B keeps its own entry').toEqual({
      lastUsed: mixed,
      byQuiz: { [quizA.id]: ALL_SETTINGS_OFF, [quizB.id]: mixed },
    });
    await expectSwitches(page, SWITCHES_PL, [SWITCHES_PL.date]);

    // Both quizzes reload their own settings.
    await page.goto(`/edu/quizzes/${quizA.id}/print`);
    await expect(page.locator('h1')).toHaveText(quizA.title);
    await expect(settingsRow(page, SWITCHES_PL.name).getByRole('switch')).toBeVisible();
    await expectSwitches(page, SWITCHES_PL, []);

    await page.goto(`/edu/quizzes/${quizB.id}/print`);
    await expect(page.locator('h1')).toHaveText(quizB.title);
    await expect(settingsRow(page, SWITCHES_PL.name).getByRole('switch')).toBeVisible();
    await expectSwitches(page, SWITCHES_PL, [SWITCHES_PL.date]);

    expect(pageErrors, 'uncaught page errors during the walk').toEqual([]);
  });

  test('a save that the browser refuses shows an error and keeps the choice', async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await installPrintCounter(page);
    await page.addInitScript((key) => {
      Storage.prototype.setItem = new Proxy(Storage.prototype.setItem, {
        apply(target, storage, args: [string, string]) {
          if (args[0] === key) {
            throw new DOMException('full', 'QuotaExceededError');
          }
          Reflect.apply(target, storage, args);
        },
      });
    }, STORAGE_KEY);

    await loginAs(page, loadTenant(CASE), 'teacher', { locale: 'pl', waitFor: /\/edu(\/|$)/ });
    const quiz = await createQuizWithQuestions(page, 'odmowa');
    await openPrintView(
      page,
      quiz,
      { menuPrefix: PL.menuPrefix, print: PL.print, settingsTitle: PL.settingsTitle },
      SWITCHES_PL.name,
    );

    await setSwitch(page, SWITCHES_PL.date, false);

    await expect(
      page.getByText(PL.settingsSaveFailed, { exact: true }),
      'the refused save shows the localized error',
    ).toBeVisible();
    await expect(page.getByText(PL.settingsSaved, { exact: true })).toHaveCount(0);
    await expect(settingsRow(page, SWITCHES_PL.date).getByRole('switch')).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await expect(
      page.locator('.print-container').getByText(PL.date, { exact: true }),
      'the refused choice still drives the preview',
    ).toHaveCount(0);
    expect(await storedSettings(page), 'nothing was written').toBeNull();

    // Printing still works and the error stays instead of claiming success.
    await page.getByRole('button', { name: PL.print, exact: true }).click();
    await expect.poll(() => printCalls(page), 'the print button still opens the dialog').toBe(1);
    await expect(page.getByText(PL.settingsSaveFailed, { exact: true })).toBeVisible();
    await expect(page.getByText(PL.settingsSaved, { exact: true })).toHaveCount(0);

    expect(pageErrors, 'uncaught page errors during the walk').toEqual([]);
  });

  test('the English locale renders the same menu and print page', async ({ page }) => {
    test.setTimeout(RUN_TIMEOUT);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await installPrintCounter(page);

    await loginAs(page, loadTenant(CASE), 'teacher', { locale: 'en', waitFor: /\/edu(\/|$)/ });
    const quiz = await createQuizWithQuestions(page, 'english');

    await page.goto(`/edu/quizzes/${quiz.id}`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('h1')).toHaveText(quiz.title);
    await expect(page.getByRole('link', { name: EN.createAssignment, exact: true })).toBeVisible();

    const menu = await openQuizMenu(page, quiz, EN.menuPrefix);
    await expect(menu.getByRole('menuitem')).toHaveCount(3);
    expect(await menu.getByRole('menuitem').allTextContents()).toEqual([
      EN.edit,
      EN.print,
      EN.delete,
    ]);
    await menu.getByRole('menuitem', { name: EN.print, exact: true }).click();

    await expect(page).toHaveURL(new RegExp(`/edu/quizzes/${quiz.id}/print$`));
    await expect(page.getByRole('heading', { name: EN.settingsTitle })).toBeVisible();
    await expect(page.getByText(EN.printHint, { exact: true })).toBeVisible();
    await expect(settingsRow(page, SWITCHES_EN.name).getByRole('switch')).toBeVisible();
    await expectSwitches(page, SWITCHES_EN, Object.values(SWITCHES_EN));
    expect(await printCalls(page), 'loading the English print page calls no window.print()').toBe(
      0,
    );

    await page.getByRole('button', { name: EN.print, exact: true }).click();
    await expect
      .poll(() => printCalls(page), 'the English Print button calls window.print()')
      .toBe(1);
    await expect(
      page.locator('.print-container').locator('.answer-key').getByRole('heading'),
    ).toHaveText(EN.answerKey);
    expect(await storedSettings(page), 'the English page saved the settings').toEqual({
      lastUsed: ALL_SETTINGS_ON,
      byQuiz: { [quiz.id]: ALL_SETTINGS_ON },
    });

    expect(pageErrors, 'uncaught page errors during the walk').toEqual([]);
  });
});
