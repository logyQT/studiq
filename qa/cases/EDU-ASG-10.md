# EDU-ASG-10 — Wydruk quizu i klucz odpowiedzi

- id: EDU-ASG-10
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Quizy (/edu/quizzes)
- prereqs: none (self-contained tenant — see Seed)
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Kartkówka z pytaniami.

## Seed (QA-suite)

- Tenant: the case's own `content` tenant (`__tests__/qa/profiles/EDU-ASG-10.json`), seeded with
  `bun scripts/qa-tenant.ts EDU-ASG-10 --fresh` — one fresh run suffix per independent run.
  All ids come from `tenantKey('qa/cases/EDU-ASG-10.md', 'EDU-ASG-10#<run>', 'qa-shared')` +
  `tenantId(key, entity)`.
- Account: the tenant's `users.teacher`
  (`loginAs(page, tenant, 'teacher', { locale: 'pl' })`). No legacy/manual account
  (`teacher-classroom@dev.local`, `pass`) is used. The English pass logs in with
  `locale: 'en'` and checks the same menu and print page copy.
- Organization: `qa-edu-asg-10-<suffix>` with a manager, an educator and a student, plus the
  default group `G1`; the educator's active org is the tenant org.
- Plan: the `content` tenant sits on the `hub` org plan and personal `plus`, so the educator
  holds `quiz.templates` for the quiz fixture writes and the delete action.
- Content: the spec builds the prerequisite through the product API — one personal bank with
  one multiple-choice, one true/false and one open question, attached to a fresh quiz
  („Quiz wydruk …”). Bank and questions are found-or-created per run, so a CI retry on the same
  tenant reuses them instead of spending the educator's `max_question_banks` / `max_questions`
  quota.
- Detail header: `/edu/quizzes/<id>` has one top-level action, „Utwórz kartkówkę” (a link to
  `/edu/assignments/new?quizId=<quiz id>`). Edytuj, Drukuj and Usuń live in the three-dot action
  menu whose accessible name is „Więcej akcji: <nazwa quizu>” (English: „More actions: <quiz
  name>”); the menu opens from the keyboard and its items carry the `menuitem` role. Delete is
  withheld without `quiz.templates`; Print stays either way. The page has no „Akcje” card and no
  „Drukuj pusty test” action. The old `/edu/quizzes/settings`,
  `/edu/assignments/<id>/print` and `/edu/assignments/settings` routes do not exist (the
  settings pages are gone; the assignment print path renders the not-found screen).
- Print page: `/edu/quizzes/<id>/print` is the page-level settings step before printing. It shows
  the five switches („Pole imienia i nazwiska”, „Pole klasy”, „Pole daty”, „Punkty za pytanie”,
  „Klucz odpowiedzi”), the live print preview and the primary „Drukuj” button (English: „Print”).
  Loading the page does not call `window.print()`; clicking „Drukuj” saves the current settings and
  then calls `window.print()`. `EduQuizPrintPage` owns the page copy in both locales.
- Print settings: stored device-side in `localStorage` under `quiz-print-settings` as
  `{ lastUsed, byQuiz }`. Each toggle saves immediately for the current quiz id and updates
  `lastUsed`; a quiz with its own entry reloads it, and a quiz with no entry starts from `lastUsed`;
  with neither entry the five defaults (all on) apply. Each test starts from an empty browser
  context, so the documented defaults (every field on) apply until the test changes them.
- Settings readiness (#852): until storage has been read, the five switches stay invisible and
  disabled and the print button waits (disabled); the preview renders only after the read. After
  a reload the page shows the saved switches and never a different value first. If the browser
  refuses a save, the page keeps the in-memory choice, shows „Nie udało się zapisać ustawień na tym
  urządzeniu.” and claims no success.
- Nothing shared is read or written: no admin setting, feature flag, plan, platform stat or
  singleton row, and no other tenant.
- UI notes (Polish UI): the preview carries the quiz title and description, „Razem: 3 punktów”,
  the „Imię i nazwisko:” / „Klasa:” / „Data:” lines, the numbered questions with „1 pkt” next to
  each, choice bubbles (mcq), checkboxes (true/false) and three answer lines for the open
  question. „Klucz odpowiedzi” lists the correct option per question and marks the open one
  „(pytanie otwarte)”. Emulated print media hides the hint, the dashboard sidebar and the header,
  and forces the key onto its own page (`break-before: page`); `page.pdf()` produces a multi-page
  PDF with the key on its own page.

## Steps

1. Na szczegółach quizu otwórz menu akcji („Więcej akcji: <nazwa quizu>”) i wybierz „Drukuj”.
2. Na stronie druku sprawdź pięć przełączników i podgląd wydruku; zmień ustawienia lub zostaw
   domyślne (wszystkie włączone).
3. Kliknij „Drukuj”, a następnie użyj „Zapisz jako PDF”.

## Expected result

- Widok zoptymalizowany do druku z podpowiedzią „Użyj Drukuj, Ctrl+P lub Cmd+P, aby zapisać
  podgląd jako PDF.” i pięcioma przełącznikami ustawień.
- Elementy pól na wydruku zgodne z ustawieniami drukowania (zapisanymi osobno dla każdego quizu,
  z ostatnimi użytymi dla nowego quizu); pytanie otwarte oznaczone „(pytanie otwarte)”.
- Klucz odpowiedzi na osobnej stronie, jeśli włączony.
- Menu akcji zawiera „Edytuj”, „Drukuj” i (przy uprawnieniu `quiz.templates`) „Usuń”; nagłówek ma
  tylko „Utwórz kartkówkę”, a strona nie ma karty „Akcje” ani „Drukuj pusty test”.
