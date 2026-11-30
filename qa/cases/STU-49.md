# STU-49 — Generator fiszek z PDF (AI)

- id: STU-49
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Asystent AI (/app/ai)
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

AI włączone; plik PDF z tekstem.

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

Status: the attachment half is automated outside the QA suite, by `__tests__/e2e/ai-chat-material.spec.ts`
(the picker, the sent message, the refusals) and `__tests__/integration/ai-material-upload.test.ts` (the
route: 413, 422 per reason, a spoofed `Content-Type`, the entitlement). The QA-suite spec with a fake-llm
fixture (`__tests__/qa/STU/STU-49.spec.ts`, `ai-suite`) is **not written yet**: it needs its own tenant
profile and an `ai-suite` router entry, and neither could be exercised where this was written. Until it is,
the case stays open in #926.

## Steps

1. W widoku talii kliknij „Generuj z AI”.
2. Prześlij plik PDF, wybierz język (Polski/Angielski), kliknij „Generuj Fiszki”.
3. Zachowaj/odrzuć karty („Zachowaj”/„Odrzuć”), edytuj temat, wpisz nazwę talii, „Zapisz Talię”.
4. Spróbuj wgrać plik inny niż PDF.

## Expected result

- Postęp „Przetwarzanie części X z Y”, licznik „Wygenerowano do tej pory (N)”.
- Po zakończeniu „Generowanie zakończone!”, zapis daje toast „Talia utworzona z N fiszkami”.
- Plik nie-PDF → „Akceptowane są tylko pliki PDF”. Brak zachowanych kart → „Nie zachowano żadnych fiszek…”.
