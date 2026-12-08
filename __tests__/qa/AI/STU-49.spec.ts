import { expect, type Page, test } from '@playwright/test';
import { z } from 'zod';
import { fakeLlm } from '#test/qa/AI/fake-llm';
import { loadTenant, loginAs } from '#test/qa/fixtures/tenant';

/**
 * STU-49 — Czat AI – fiszki z załączonego pliku (`/app/ai`).
 *
 * Case: attach a file to the chat and ask for flashcards from it; a file the
 * server cannot read is refused. The model is the fake inference server
 * (`bun run mock:llm`); the upload route is the real one, so what the app does
 * with the bytes (the type check, the 128 KB cap, the text) is not stubbed.
 * Fixture: `scripts/fake-llm/cases/STU-49.material-flashcards.json`.
 *
 * Tenant: `bun scripts/qa-tenant.ts STU-49 --fresh` (the same `content` profile on
 * the `hub` plan with `personalPlan: "plus"` as STU-48, so the student has `ai.chat`).
 *
 * Reconciliation (`qa/cases/STU-49.md`): the case describes a PDF generator page
 * („Generuj z AI”, „Przetwarzanie części X z Y”) that the app does not have. The
 * attachment channel is the chat (#1153) and it reads plain text only, so the
 * non-PDF refusal of step 4 becomes: a PDF, an image, an empty file and a file over
 * 128 KB are each refused with their own message. Keep / discard / name / save are
 * the flow of STU-48 and are only exercised here up to the saved deck.
 *
 * Walk (2026-12-08, `test/stu-49-material-spec` @ 56925c6, production build at :3001,
 * fake server on :4321): an attached `komorka.txt` shows the file chip in the bubble
 * and not the file text; the model request carries the typed text and the file text;
 * the three cards save into the deck „Organelle komórki”. A PDF, a PNG, an empty file
 * and a 129 KB file are each refused with their own message, the typed text stays in
 * the box, and the fake server journal stays empty. Result: 5 passed (19.1s, fresh
 * tenant), and 5 passed (15.1s) after the mutation was reverted.
 *
 * Mutation (proves this spec can fail): in
 * `apps/web/src/app/(backend)/api/v1/ai/material/upload/route.ts:56`, send
 * `content: ''` in place of `result.content`, rebuild, run the first test. Result:
 * KILLED at `STU-49.spec.ts:112` — `expect(sent).toContain('Mitochondrium jest
 * organellum')` failed, and the received request carried
 * `"Material from the attached file \"komorka.txt\":\n\n"` with no file text after it.
 * Then raise `MATERIAL_MAX_BYTES` in `packages/server/src/lib/ai/material.ts:15` to
 * 256 KB, rebuild, run `-g "refuses duzy"`. Result: KILLED — the assertion on
 * „Ten plik jest za duży. Limit to 128 KB.” found no visible element, so the
 * refusal message never appeared.
 */

const CASE = 'STU-49';

const MATERIAL =
  'Mitochondrium jest organellum, które wytwarza większość ATP w komórce. ' +
  'Jądro komórkowe przechowuje DNA. Rybosomy syntetyzują białka.';

const NOT_READABLE = 'Ten typ pliku nie jest jeszcze obsługiwany. Dołącz plik .txt lub .md.';

const decksSchema = z.object({
  data: z.object({ items: z.array(z.object({ id: z.string(), name: z.string() })) }),
});
const cardsSchema = z.object({
  data: z.object({ items: z.array(z.object({ back: z.string() })) }),
});

async function openChat(page: Page): Promise<void> {
  await loginAs(page, loadTenant(CASE), 'student', {
    locale: 'pl',
    waitFor: /\/app(\/|$)/,
  });
  await page.goto('/app/ai');
  await expect(page.getByPlaceholder('Zapytaj Q')).toBeVisible();
}

const attach = (page: Page, name: string, buffer: Buffer, mimeType: string) =>
  page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });

async function send(page: Page, text: string): Promise<void> {
  await page.getByPlaceholder('Zapytaj Q').fill(text);
  await page.getByRole('button', { name: /^Wyślij/ }).click();
}

const REFUSED = [
  {
    name: 'wyklad.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'),
    message: NOT_READABLE,
  },
  {
    name: 'zdjecie.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
    message: NOT_READABLE,
  },
  {
    name: 'pusty.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(0),
    message: 'Ten plik jest pusty.',
  },
  {
    name: 'duzy.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(129 * 1024, 'a'),
    message: 'Ten plik jest za duży. Limit to 128 KB.',
  },
];

test.describe('@case:STU-49 @area:STU @prio:P2 AI chat flashcards from an attached file', () => {
  test.beforeEach(async () => {
    await fakeLlm.reset();
  });

  test('turns an attached text file into flashcards, with the file text in the request and not in the bubble', async ({
    page,
  }) => {
    await openChat(page);
    await attach(page, 'komorka.txt', Buffer.from(MATERIAL), 'text/plain');
    await expect(page.getByText('komorka.txt')).toBeVisible();
    await send(page, 'Stwórz fiszki z tego pliku');

    await expect(page.getByText('Wygenerowano 3 fiszki')).toBeVisible();
    for (const back of ['Mitochondrium', 'W jądrze komórkowym', 'Białka']) {
      await expect(page.getByText(back, { exact: true })).toBeVisible();
    }

    // The bubble shows what the student typed and the file chip, never the file's text.
    await expect(page.getByText('Stwórz fiszki z tego pliku', { exact: true })).toBeVisible();
    await expect(page.getByText(MATERIAL)).toHaveCount(0);

    // The model, on the other hand, got both: the typed text and the file's text.
    const requests = await fakeLlm.requestsOf('STU-49:material-flashcards');
    expect(requests.map((entry) => entry.turn)).toEqual([0, 1]);
    const sent = JSON.stringify(requests[0]?.request);
    expect(sent).toContain('Stwórz fiszki z tego pliku');
    expect(sent).toContain('Mitochondrium jest organellum');

    // Saving is the flow of STU-48; here it only has to end in a deck with the three cards.
    await expect(page.getByPlaceholder('AI Wygenerowane Fiszki')).toHaveValue('Organelle komórki');
    await page.getByRole('button', { name: /^Zapisz 3 fisz/ }).click();
    await expect(page.getByText('Zapisano 3 fiszki do talii')).toBeVisible();

    const decks = decksSchema.parse(
      await (await page.request.get('/api/v1/flashcards/decks')).json(),
    );
    const deck = decks.data.items.find((item) => item.name === 'Organelle komórki');
    expect(deck).toBeDefined();
    const cards = await page.request.get(`/api/v1/flashcards?deckIds=${deck?.id ?? ''}`);
    expect(
      cardsSchema
        .parse(await cards.json())
        .data.items.map((card) => card.back)
        .toSorted(),
    ).toEqual(['Białka', 'Mitochondrium', 'W jądrze komórkowym']);
  });

  for (const file of REFUSED) {
    test(`refuses ${file.name} with a message, keeps the typed text and never calls the model`, async ({
      page,
    }) => {
      await openChat(page);
      await attach(page, file.name, file.buffer, file.mimeType);
      await send(page, 'Stwórz fiszki z tego pliku');

      await expect(page.getByText(file.message)).toBeVisible();
      await expect(page.getByPlaceholder('Zapytaj Q')).toHaveValue('Stwórz fiszki z tego pliku');
      await expect(page.getByText(file.name)).toBeVisible();
      expect(await fakeLlm.journal()).toHaveLength(0);
    });
  }
});
