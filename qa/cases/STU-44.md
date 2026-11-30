# STU-44 — Statystyki – „Aktywność” (/app/stats/activity)

- id: STU-44
- priority: P2 ważny
- module: STU – Panel studenta (/app)
- section: Statystyki studenta
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Konto po nauce w ostatnich dniach.

## Seed (tenant model, reconciled)

The legacy manual seed (`student1@dev.local`, password `pass`) is not used. The
case runs on its own tenant, seeded before every independent run:

```bash
bun scripts/qa-tenant.ts STU-44 --fresh
```

- Profile: none — the default `content` shape: one organization with a manager, an
  educator and the `student` account the case logs in as, plus the default group
  `G1`.
- Tenant key: `tenantKey('qa/cases/STU-44.md', 'STU-44#<run>', 'qa-shared')`; every
  org/user/card id derives from it via `tenantId`.
- Study history: the spec builds it. A `STU-44 <run>` deck with three cards and six
  reviews under one session id (four correct) through the product API, plus three
  past days (3, 20 and 40 days back) in the student's own daily rollup — the
  product only ever records today. The daily goal is set to 30 with
  `PUT /api/v1/flashcards/practice/settings`.
- The four counters, the goal line and the three ranges are asserted against
  `/api/v1/stats/activity` and `/api/v1/flashcards/practice/states`, so the spec
  does not hard-code a seeded count.

Spec: `__tests__/qa/STU/STU-44.spec.ts` (Playwright, `__tests__/qa/STU/`).

## Steps

1. Otwórz /app/stats/activity.
2. Przełącz zakres 7 dni / 30 dni / 1 rok.

## Expected result

- Wykres „Aktywność dzienna”, liczniki: Powtórki w tym tygodniu, Poprawne, Do powtórki dziś, Dzienny cel.
- Zmiana zakresu przelicza wykres bez błędów.
- Dzisiejsze powtórki zgadzają się z faktycznie wykonanymi w sesjach.
