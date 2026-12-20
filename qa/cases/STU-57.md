# STU-57 — Czat AI – zatwierdzanie zmian w istniejących taliach i fiszkach

- id: STU-57
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Asystent AI (/app/ai)
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

AI włączone.

## Seed (QA-suite)

- Not a shard case: it runs in the `ai-suite` job (`__tests__/qa/AI/STU-57.spec.ts`)
  against the fake inference server (`bun run mock:llm`).
- Tenant: `bun scripts/qa-tenant.ts STU-57 --fresh` (`__tests__/qa/profiles/STU-57.json`
  → `content` on the `hub` plan with `personalPlan: "plus"`). The spec signs in as the
  tenant's `users.student`.
- The model's answers are the fixtures `scripts/fake-llm/cases/STU-57.approve-create.json`
  and `scripts/fake-llm/cases/STU-57.reject-create.json`.

## Steps

1. Zaloguj się jako student i otwórz `/app/flashcards`, a następnie przejdź w menu do `/app/ai`.
2. Wpisz „STU-57 zatwierdź talię” i wyślij wiadomość.
3. Poczekaj na kartę zatwierdzenia z przyciskami „Zatwierdź” i „Odrzuć”.
4. Kliknij „Zatwierdź”.
5. Wróć w menu do `/app/flashcards`.
6. Wróć do `/app/ai`, wpisz „STU-57 odrzuć talię” i wyślij wiadomość.
7. Poczekaj na kartę zatwierdzenia i kliknij „Odrzuć”.

## Expected result

- Przed zatwierdzeniem talia „STU-57 Zatwierdzona Talia” nie istnieje w API ani w bazie.
- Po zatwierdzeniu talia jest utworzona (właścicielem jest student) i widoczna na liście talii bez przeładowania strony.
- Po odrzuceniu talia „STU-57 Odrzucona Talia” nie istnieje, w czacie widać „Odrzucono — nic nie zmieniono”, a model otrzymuje wynik odrzucenia.
