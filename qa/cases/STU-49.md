# STU-49 — Generator fiszek z PDF (AI)

- id: STU-49
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Asystent AI (/app/ai)
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

AI włączone; plik PDF z tekstem.

## Seed (QA-suite)

- Runs in the `ai-suite` job (`__tests__/qa/AI/STU-49.spec.ts`) against the fake
  inference server (`bun run mock:llm`); the upload route is the real one.
- Tenant: `bun scripts/qa-tenant.ts STU-49 --fresh` (`content` on the `hub` plan with
  `personalPlan: "plus"`, so the student's personal Plus plan carries `ai.chat`). The
  spec signs in as the tenant's `users.student`.
- The model's answers are the fixture
  `scripts/fake-llm/cases/STU-49.material-flashcards.json`. The spec writes the
  attached file itself, so the tenant seeds no document.

## Reconciliation (QA-suite, 2026-11-30)

The case describes a dedicated generator page („Generuj z AI”, „Przetwarzanie części X z Y”, „Zapisz Talię”)
fed with a PDF. The app has neither: the page does not exist, and the only attachment channel is the one
in the chat on `/app/ai` (#1153), which reads **plain text** (`.txt`, `.md`, `.markdown`) in memory and
keeps nothing. PDF and DOCX are not supported on purpose: reading them needs an extraction dependency the
issue left out of scope, so the picker offers only what the server reads.

How the steps map onto what shipped:

1. Open the chat (`/app/ai`), not a deck.
2. Attach a text file and ask for flashcards from it („Stwórz fiszki z tego pliku”). The model gets the
   file's text as a second part of the message; the bubble shows the file name, not its text.
3. Keep / discard cards, name the deck and save are the flow of `STU-48`, unchanged.
4. A file the server cannot read is refused with a message (`AiChatPage.material_*`: too large over
   128 KB, unsupported type, not readable text, empty) and the text the user typed stays in the box.

The strings of the expected result that no longer exist: „Przetwarzanie części X z Y”, „Wygenerowano do tej
pory (N)”, „Generowanie zakończone!” and „Akceptowane są tylko pliki PDF”.

Status: automated in the QA suite by `__tests__/qa/AI/STU-49.spec.ts` (the `ai-suite` job, against the fake
inference server and the **real** upload route), profile `__tests__/qa/profiles/STU-49.json`, fixture
`scripts/fake-llm/cases/STU-49.material-flashcards.json`. Two kinds of test:

- an attached `.txt` becomes flashcards: the file chip (not the file text) is in the bubble, the model
  request carries both the typed text and the file text, and the cards save into a deck;
- a PDF, an image, an empty file and a file over 128 KB are each refused with their own message, the typed
  text stays in the box, and the model is never called.

The cases below keep the original wording. Alongside, `__tests__/e2e/ai-chat-material.spec.ts` (picker,
wire, refusals with a stubbed route) and `__tests__/integration/ai-material-upload.test.ts` (the route: 413,
422 per reason, a spoofed `Content-Type`, the entitlement) cover the pieces. The walk and mutation record
lives in the spec docblock, not here.

## Steps

1. W widoku talii kliknij „Generuj z AI”.
2. Prześlij plik PDF, wybierz język (Polski/Angielski), kliknij „Generuj Fiszki”.
3. Zachowaj/odrzuć karty („Zachowaj”/„Odrzuć”), edytuj temat, wpisz nazwę talii, „Zapisz Talię”.
4. Spróbuj wgrać plik inny niż PDF.

## Expected result

- Postęp „Przetwarzanie części X z Y”, licznik „Wygenerowano do tej pory (N)”.
- Po zakończeniu „Generowanie zakończone!”, zapis daje toast „Talia utworzona z N fiszkami”.
- Plik nie-PDF → „Akceptowane są tylko pliki PDF”. Brak zachowanych kart → „Nie zachowano żadnych fiszek…”.
