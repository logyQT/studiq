# MGR-SEAT-01 — Zakup miejsc (symulacja)

- id: MGR-SEAT-01
- priority: P2 ważny
- module: MGR – Panel managera organizacji (/manage)
- section: Licencje / miejsca (/manage/seats)
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Amendment (2026-11-26, B2 #1493)

Seats were frozen at the UI: `/manage/seats` kept the pools and assignments tables and every
`GET`, and hid the purchase, assign and release entries. **#1511 restores the assign and release
entries**; the purchase entry returns with the pool checkout (PR3).

## Amendment (2026-11-28, #1511)

A seat pool is a licence now. The three AI tiers (`ai_lite` / `ai_pro` / `ai_max`) are
`scope='personal'`, sold on the `seat_pool` channel and carry only `seatEligible` keys. The case
buys **`ai_lite` × 3**.

The page shows a per-card quantity and **Kup miejsca** (`org.billing.manage`). The action starts
the pool checkout (`POST /api/v1/organization/seats/pools/checkout`); with the mock driver it
returns `/checkout?kind=pool&…`, the form shows the tier, the price per seat, the seat count and
the total (3 × 19,99 = **59,97**), and the completion writes the pool. The page reconciles back to
`/manage/seats` and reads the pool again. A tier with an active purchase keeps its quantity
editable and swaps **Kup miejsca** for **Zmień liczbę miejsc** — the paid-count change that
#1511 PR4 adds under `org.billing.manage` (operator decision: the right-size control lives in the
purchased tier card, and the pools table gains no controls).

A licence is AI only: `ai.chat` and a monthly quota split into 5-hour, weekly and
monthly windows, with no content limit and no non-AI feature.
The page shows the three licence tier cards and resolves a pool's label from
`GET /api/v1/organization/seats/licence-plans`, so the pools and assignments rows carry the
friendly licence name (`StudiQ AI Lite`).

## Prerequisite (verbatim)

M1.

## Seed (QA-suite tenant)

Automatyzacja nie używa kont z ręcznego seeda (`manager@dev.local`, `pass`). Przypadek
potrzebuje managera organizacji i strony `/manage/seats` — dokładnie to daje tenant
`content`:

```bash
bun scripts/qa-tenant.ts MGR-SEAT-01 --fresh
```

- Klucz tenanta: `MGR-SEAT-01.md::MGR-SEAT-01#<run>::qa-shared` —
  `tenantKey('qa/cases/MGR-SEAT-01.md', 'MGR-SEAT-01#<run>', 'qa-shared')` + `tenantId`, ten
  sam schemat co fixture'y e2e. `--fresh` nadaje nowy sufiks przebiegu, więc każde
  niezależne uruchomienie dostaje świeżą organizację; identyfikatory są deterministyczne
  w obrębie przebiegu (bez losowych UUID).
- Organizacja: `qa-mgr-seat-01-<suffix>` (plan `launch`), grupa domyślna `G1`.
- Członkowie: manager (`admin`, rola org `admin`), nauczyciel i student (rola org
  `member`) — przypadek używa wyłącznie managera.
- Konto managera: `seed-manager-<hash>@dev.local` / `Seed4Test!`,
  `app_metadata.account_type = manager`.
- Świeża organizacja nie ma pul miejsc: domyślne pule z `plan_seat_allocations` zostały
  usunięte migracją `20260915000003_drop_plan_seat_allocations.sql`, więc pula odczytana
  po zakupie jest dokładnie tą, którą kupił test.
- Worker QA-suite seeduje **wspólną** bazę (`http://localhost:54421`); `scripts/qa-tenant.ts`
  bierze URL z `qa/env.json`, a klucz service role z `.env.local`.
- Spec: `__tests__/qa/MGR/MGR-SEAT-01.spec.ts`, projekt `__tests__/qa/playwright.qa.config.ts`, baseURL
  `http://localhost:3010`, `NEXT_LOCALE=pl` (kopie w przypadku są polskie).
- Izolacja: test czyta i zapisuje wyłącznie pule miejsc (`org_seat_pools`) swojej
  organizacji; nie dotyka katalogu planów, flag funkcji, statystyk platformy ani wierszy
  singletonowych.

## Steps

1. Sprawdź, że strona pokazuje karty trzech licencji AI z cenami, tabele „Pule miejsc”
   i „Przydziały”, przycisk „Przydziel miejsce” oraz przycisk „Kup miejsca” na każdej
   karcie. Akcja „Zwolnij miejsce” pojawia się przy przydziale (MGR-SEAT-03).
2. Na karcie „StudiQ AI Lite” wpisz 3 w polu „Liczba miejsc”. Karta pokazuje cenę
   za miejsce i sumę 59,97. Kliknij **Kup miejsca**.
3. Na ekranie płatności symulowanej sprawdź nazwę licencji, cenę za miejsce, liczbę
   miejsc i sumę 59,97, a następnie wypełnij kartę testową i zapłać.
4. Po powrocie na `/manage/seats` sprawdź wiersz puli i kontrolkę zakupu tej licencji.
5. Spróbuj ilości 0 oraz ujemnej przez API produktu: `POST /api/v1/organization/seats/pools`
   `{"planKey":"ai_lite","quantity":0}` i `{"planKey":"ai_lite","quantity":-2}`.

## Expected result

- Strona renderuje karty trzech licencji AI z ceną za miejsce i miesięcznym limitem
  tokenów oraz tabele „Pule miejsc” i „Przydziały”; jest przycisk „Przydziel miejsce”
  i przycisk „Kup miejsca”. Akcja „Zwolnij miejsce” pojawia się przy przydziale
  (MGR-SEAT-03).
- Kliknięcie „Kup miejsca” otwiera `/checkout?kind=pool&…` z nazwą „StudiQ AI Lite”,
  ceną za miejsce, liczbą miejsc **3** i sumą **59,97**.
- Po zapłacie strona wraca na `/manage/seats`, a pula na liście ma 3 wykupione,
  0 przydzielonych, 3 dostępne; wiersz nosi przyjazną nazwę licencji „StudiQ AI Lite”.
- Kupiona licencja ma nadal edytowalne pole „Liczba miejsc”, a zamiast „Kup miejsca”
  przycisk „Zmień liczbę miejsc” (zmiana liczby płatnych miejsc, #1511 PR4). Przy
  obecnej liczbie miejsc kontrolka jest widoczna, ale nieaktywna (`aria-disabled`)
  i podpowiada „To jest obecna liczba miejsc.”; inna liczba ją odblokowuje.
- `POST` z ilością 0 lub ujemną zwraca **422** `UNPROCESSABLE_ENTITY` i nie zmienia puli
  (nadal 3 / 0).
