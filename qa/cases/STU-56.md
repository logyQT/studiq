# STU-56 — Licznik „do powtórki dziś” równa się kolejce powtórek

- id: STU-56
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Pulpit (/app) i sesja powtórek
- prereqs: none (self-contained tenant — see Seed)
- source: #1815 (defect found in the #1793 review)

## Prerequisite (verbatim)

Zalogowany student z fiszkami do powtórki, w tym z zawieszoną fiszką, fiszką w
zawieszonej talii i fiszką w odpoczynku leecha.

## Seed (tenant model)

- tenant key: `tenantKey("qa/cases/STU-56.md", "STU-56", "qa-shared")`; each
  independent run adds a suffix — `tenantKey(..., "STU-56#<suffix>", ...)`
- seed: `bun scripts/qa-tenant.ts STU-56 --fresh` (profile `content`,
  `__tests__/qa/profiles/STU-56.json`) → org `qa-stu-56-<suffix>` with
  manager/teacher/student; the dashboard user is the tenant's `student`
  (`QA student`), logged in **without** an active org (personal scope)
- the seeded tenant starts with no content. The spec builds four decks with one
  card each through the product API, records one practice per card, and ages
  only those four review-state rows into the past so each card is due. It then
  writes the two product suspensions (card and deck) and moves the fourth review
  state into an active leech rest (`leech_rest_until`) — the documented "time"
  exception in `__tests__/helpers/db-admin.ts`, because the product has no
  "rest this card now" action. Every row is keyed by an id this spec created; no
  other tenant, plan, flag or global row is read or written.

Spec: `__tests__/qa/STU/STU-56.spec.ts` (Playwright, `__tests__/qa/STU/`).

## Steps

1. Zaloguj studenta bez aktywnej organizacji i otwórz /app.
2. Utwórz cztery talie z jedną fiszką każda, wykonaj po jednej powtórce na
   fiszkę i ustaw wszystkie cztery fiszki jako „do powtórki dziś”.
3. Zawieś drugą fiszkę (akcja „Zawieś” na fiszce) i czwartą talię (akcja
   „Zawieś” na talii). Trzecią fiszkę pozostaw w odpoczynku leecha.
4. Odczytaj `GET /api/v1/stats/student` (`dueToday`) i
   `GET /api/v1/flashcards/practice/due/count` (`count`); odśwież /app.
5. Przełącz język na `en` i odśwież /app.

## Expected result

- `dueToday` i `count` są równe **1** w obu odczytach: liczy się tylko pierwsza,
  niezawieszona fiszka. Zawieszona fiszka, fiszka w zawieszonej talii i fiszka w
  odpoczynku leecha nie są liczone w żadnym z odczytów.
- Pulpit (pl) pokazuje „Masz 1 fiszkę do powtórki dzisiaj.”, a nie 2, 3 lub 4.
- Pulpit (en) pokazuje „You have 1 card due for review today.”.
- Brak surowych kluczy tłumaczeń i tekstów „NaN”/„undefined” na /app.
