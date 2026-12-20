# STU-02 — Lista „Następne kroki” (student)

- id: STU-02
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Pulpit (/app)
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany test-student@dev.local (brak treści).

## Prereqs (tenant model)

The case's own tenant, seeded by `bun scripts/qa-tenant.ts STU-02 --fresh` (never
the legacy `test-student@dev.local` / `pass` account):

- key: `tenantKey('qa/cases/STU-02.md', 'STU-02#<run suffix>', 'qa-shared')`
- `__tests__/qa/profiles/STU-02.json` declares the default `content` profile: one
  organization with its manager/teacher and the `student` account the case logs
  in as. The student starts with **no content** (no deck, flashcard, question or
  quiz attempt), which is the case's „brak treści” prerequisite.
- the spec builds its deck, flashcard, question and quiz attempt inside that
  tenant through the student's own session; every id comes from `tenantKey` /
  `tenantId`, and no global row (admin settings, feature flags, plan catalogue,
  platform stats) is read or written.

The case walks the self-study checklist, so the student is in no class: the spec
removes the seeded group membership first. A class member sees other steps (#1332).

## Steps

1. Na pulpicie sprawdź kartę „Następne kroki”.
2. Wykonuj kolejno: utwórz talię, dodaj fiszkę („Dodaj swój materiał”), rozwiąż quiz i sprawdź opcjonalny krok „Dołącz do klasy”.
3. Po każdym kroku wróć na /app.

## Expected result

- Kroki: „Utwórz swoją pierwszą talię”, „Dodaj swój materiał”, „Rozwiąż swój pierwszy quiz”, „Dołącz do klasy” (krok opcjonalny, z odznaką „Opcjonalne”).
- Wykonane kroki są odznaczane/przekreślane zgodnie z faktycznym stanem danych.
- Po ukończeniu wymaganych kroków karta pokazuje „Wszystko gotowe” i można ją ukryć („Wszystkie kroki są wykonane. Możesz ukryć tę listę.”).
