# ONB-02 — Utworzenie klasy (bez zaproszeń)

- id: ONB-02
- priority: P1 krytyczny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Nauczyciel – konfiguracja klasy
- prereqs: ONB-01
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

ONB-01.

## Prerequisite context

### ONB-01 — Nauczyciel bez organizacji → /setup

_Warunek wstępny: Zalogowany test.teacher01@example.com (bez organizacji)._

1. Po zalogowaniu obserwuj adres.
2. Sprawdź ekran „Przygotuj swoją przestrzeń.”.

Expected:

- Automatyczne przekierowanie na `/setup`.
- Widoczne akcje „Utwórz swoją przestrzeń” i „Dołącz”.
- Próba wejścia na `/edu` przekierowuje z powrotem na `/setup`.

## Seed (QA-suite tenant)

Automatyzacja nie używa kont z ręcznego seeda (`test.teacher01@example.com`, `pass`).
Przypadek wymaga nauczyciela **bez organizacji** — czyli stanu pierwszego uruchomienia.
Tenant `bare` to jeden edukator bez organizacji i bez grupy:

```bash
bun scripts/qa-tenant.ts ONB-02 --profile bare --fresh
```

- Klucz tenanta: `ONB-02.md::ONB-02#<run>::qa-shared` —
  `tenantKey('qa/cases/ONB-02.md', 'ONB-02#<run>', 'qa-shared')` + `tenantId`, ten sam schemat
  co fixture'y e2e. `--fresh` nadaje nowy sufiks przebiegu, więc każdy niezależny przebieg
  dostaje nauczyciela, który nigdy nie przeszedł onboardingu; identyfikatory są deterministyczne
  w obrębie przebiegu (bez losowych UUID).
- Konto: `seed-educator-<hash>@dev.local` / `Seed4Test!`, `app_metadata.account_type = educator`,
  **zero** wierszy `org_members`.
- Worker QA-suite seeduje **wspólną** bazę (`http://localhost:54421`); `scripts/qa-tenant.ts`
  bierze URL z `qa/env.json`, a klucz service role z `.env.local`.
- Spec: `__tests__/qa/ONB/ONB-02.spec.ts`, projekt `__tests__/qa/playwright.qa.config.ts`, baseURL
  `http://localhost:3010`, `NEXT_LOCALE=pl` (kopie interfejsu w przypadku są polskie).
- Izolacja: po utworzeniu klasy nauczyciel należy tylko do swojej nowej organizacji; test nie
  czyta ani nie zmienia innego tenanta, flag funkcji, planów ani wierszy singletonowych.

## Steps (reconciled with the `/setup` shell)

1. Na ekranie akcji `/setup` kliknij „Dalej” (akcja „Utwórz swoją przestrzeń”).
2. Wpisz nazwę „Moja Klasa” i kliknij „Utwórz i wejdź”.
3. Na ekranie potwierdzenia kliknij „Przejdź do prowadzenia”.

## Expected result

- Formularz „Nazwij swoją pierwszą klasę.” ma pole „Nazwa klasy”; nie zawiera wierszy zaproszeń.
- „Utwórz i wejdź” wysyła `POST /api/v1/setup/finalize` i pokazuje ekran „Gotowe. Miłej pracy.”.
- „Przejdź do prowadzenia” otwiera `/edu`; w pasku bocznym przełącznik organizacji pokazuje
  „Moja Klasa” z rolą „Admin”.

## Observed during the suite walk (slice 8, pl)

- Logowanie konta bez organizacji: `/login` odsyła zalogowanego użytkownika
  (307) na neutralny `/dashboard`; landing czeka, aż `/me/orgs` zwróci pustą listę,
  i przekierowuje na `/setup`. Wejście na `/edu` wraca na `/setup` po stronie klienta.
- `/setup`: nagłówek „Przygotuj swoją przestrzeń.”, karta „Utwórz swoją przestrzeń”
  i przyciski „Dalej” / „Dołącz”. „Dalej” otwiera formularz „Nazwij swoją pierwszą klasę.”
  z polem „Nazwa klasy” (placeholder „np. Matematyka 2B”); brak pól zaproszeń.
- „Utwórz i wejdź” → `POST /api/v1/setup/finalize` **200** z `destination: "/edu"`;
  ekran „Gotowe. Miłej pracy.” z opisem „Twoja przestrzeń z klasą jest gotowa.” i przyciskiem
  „Przejdź do prowadzenia”.
- „Przejdź do prowadzenia” → **`/edu`** (brak powrotu na `/setup`). Pasek boczny pokazuje
  nazwę klasy i rolę „Admin”; `GET /api/v1/me/orgs` zwraca dokładnie jedną organizację z
  `orgRoleName: "admin"` i `isActive: true`.
