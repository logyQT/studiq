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
`/manage/seats` and reads the pool again. A tier that already has a pool keeps **Kup miejsca**
visible but disabled, with a tooltip that says the licence is already purchased and that
changing the seat count arrives later (operator decision: a control disabled because an action
is _not yet_ possible stays visible).

A licence is AI only: `ai.chat` and a daily quota, with no content limit and no non-AI feature.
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

- Strona renderuje karty „Licencje AI na miejsca” z ceną za miejsce i dziennym limitem
  tokenów oraz tabele „Pule miejsc” i „Przydziały”; jest przycisk „Przydziel miejsce”
  i przycisk „Kup miejsca”. Akcja „Zwolnij miejsce” pojawia się przy przydziale
  (MGR-SEAT-03).
- Kliknięcie „Kup miejsca” otwiera `/checkout?kind=pool&…` z nazwą „StudiQ AI Lite”,
  ceną za miejsce, liczbą miejsc **3** i sumą **59,97**.
- Po zapłacie strona wraca na `/manage/seats`, a pula na liście ma 3 wykupione,
  0 przydzielonych, 3 dostępne; wiersz nosi przyjazną nazwę licencji „StudiQ AI Lite”.
- „Kup miejsca” na kupionej licencji jest widoczne, ale nieaktywne; podpowiedź mówi, że
  licencja jest już kupiona, a zmiana liczby miejsc pojawi się później.
- `POST` z ilością 0 lub ujemną zwraca **422** `UNPROCESSABLE_ENTITY` i nie zmienia puli
  (nadal 3 / 0).

## Observed during the suite walk (qa-env-8, shared app 3010 / DB 54421)

- `/manage/seats` renderuje nagłówek „Licencje miejsc”, karty trzech licencji AI i dwie karty:
  „Pule miejsc” (kolumny Plan / Wykupione / Przydzielone / Dostępne) oraz „Przydziały”. Świeża
  organizacja pokazuje „Brak skonfigurowanych pul miejsc” i „Nie przydzielono jeszcze
  żadnych miejsc”.
- Karta „StudiQ AI Lite” ma pole „Liczba miejsc” i przycisk „Kup miejsca”. Po wpisaniu 3
  karta pokazuje sumę 59,97. Kliknięcie przenosi na `/checkout?kind=pool&…` z podsumowaniem
  „Podsumowanie zamówienia”: licencja, cena za miejsce, liczba miejsc i suma 59,97.
- Formularz karty (symulacja) przyjmuje `4242 4242 4242 4242`, `12/30`, `123` i nazwę.
  Po zapłacie widać „Płatność udana! Przekierowywanie...”, a strona wraca na `/manage/seats`.
- Po powrocie w tabeli jest wiersz „StudiQ AI Lite” z wartościami **3 / 0 / 3**. Wartości są
  liczone po stronie serwera (`total` / `assigned`), a „Dostępne” to `total - assigned`.
- „Kup miejsca” na kupionej licencji jest nieaktywne; po najechaniu na nie pojawia się
  podpowiedź, że licencja jest już kupiona i że zmiana liczby miejsc pojawi się później.
- Krok 5 — `POST` z `quantity: 0` lub `quantity: -2` → **422**
  `{"success":false,"error":"UNPROCESSABLE_ENTITY"}` i pula pozostaje 3 / 0.
- Po odświeżeniu strony pula nadal ma 3 / 0 / 3 — stan jest trzymany w bazie, nie tylko
  w komponencie.
