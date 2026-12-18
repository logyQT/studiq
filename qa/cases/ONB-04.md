# ONB-04 — Manager bez organizacji → /setup

- id: ONB-04
- priority: P2 ważny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Manager – konfiguracja organizacji
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany test.manager01@example.com.

## Seed (QA-suite tenant)

Automatyzacja nie używa kont z ręcznego seeda (`test.manager01@example.com`, `pass`).
Przypadek wymaga managera **bez organizacji** — czyli stanu pierwszego uruchomienia
panelu `/manage`. Tenant `bare` z rolą `manager` to jedno takie konto, bez organizacji
i bez grupy:

```bash
bun scripts/qa-tenant.ts ONB-04 --profile bare --role manager --fresh
```

- Klucz tenanta: `ONB-04.md::ONB-04#<run>::qa-shared` —
  `tenantKey('qa/cases/ONB-04.md', 'ONB-04#<run>', 'qa-shared')` + `tenantId`, ten sam
  schemat co fixture'y e2e. `--fresh` nadaje nowy sufiks przebiegu, bo **przebieg
  tworzy organizację**: każde niezależne uruchomienie dostaje managera, który nigdy nie
  przeszedł onboardingu. Identyfikatory są deterministyczne w obrębie przebiegu.
- Konto: `seed-manager-<hash>@dev.local` / `Seed4Test!`, `app_metadata.account_type = manager`,
  **zero** wierszy `org_members`.
- Worker QA-suite seeduje **wspólną** bazę (`http://localhost:54421`); `scripts/qa-tenant.ts`
  bierze URL z `qa/env.json`, a klucz service role z `.env.local`.
- Spec: `__tests__/qa/ONB/ONB-04.spec.ts`, projekt `__tests__/qa/playwright.qa.config.ts`, baseURL
  `http://localhost:3010`, `NEXT_LOCALE=pl` (kopie interfejsu w przypadku są polskie).
- Izolacja: test tworzy wyłącznie organizację tego managera i czyta jej role przez
  `/api/v1/organization/roles`. Nie dotyka innego tenanta, flag funkcji, planów ani
  wierszy singletonowych.

## Steps (reconciled with the `/setup` shell)

1. Po zalogowaniu obserwuj adres.
2. Na `/setup` kliknij „Dalej” (akcja „Utwórz przestrzeń”).
3. Wpisz nazwę organizacji „Test Uczelnia” i kliknij „Utwórz i wejdź”.

## Expected result

- Przekierowanie na `/setup` z ekranem akcji „Przygotuj swoją przestrzeń.”.
- Formularz „Nazwij swoją przestrzeń.” ma pole „Nazwa przestrzeni”; pusty przycisk „Utwórz i wejdź” pokazuje lokalny błąd „Podaj nazwę przestrzeni.”.
- Po utworzeniu ekran „Gotowe. Miłej pracy.” i przycisk „Przejdź do zarządzania” prowadzą do `/manage`; w przełączniku organizacji „Test Uczelnia”, rola „Admin”.
- W bazie istnieją role systemowe organizacji: member, teacher, admin.

## Observed during the suite walk (slice 8, pl)

- Logowanie przez `/login` z managerem bez organizacji trafia (307) na neutralny
  `/dashboard`; landing czeka na `/me/orgs`, widzi zero organizacji i po stronie
  klienta podmienia adres na `/setup`. Wejście na `/manage` bezpośrednio kończy się
  przekierowaniem klienckim na `/setup`.
- `/setup` renderuje ekran akcji „Przygotuj swoją przestrzeń.” z kartą „Utwórz
  przestrzeń” i przyciskiem „Dalej”.
- Formularz tworzenia: tytuł „Nazwij swoją przestrzeń.”, pole „Nazwa przestrzeni”, przycisk „Utwórz i wejdź”. Pusty submit
  pokazuje „Podaj nazwę przestrzeni.” i nie wysyła pakietu.
- `POST /api/v1/setup/finalize` zwraca `200` z `destination: "/manage"`; ekran
  „Gotowe. Miłej pracy.” z przyciskiem „Przejdź do zarządzania” przechodzi na `/manage`.
  Przełącznik organizacji w pasku bocznym pokazuje „Test Uczelnia” i rolę „Admin”.
- `GET /api/v1/me/orgs` zwraca dokładnie jedną organizację, aktywną, z rolą
  `orgRoleName: admin`. `GET /api/v1/organization/roles` zwraca trzy role systemowe:
  `admin`, `member`, `teacher` (`isSystem: true`); `admin` ma 1 członka (twórcę).
- Odświeżenie `/manage` po utworzeniu organizacji nie cofa do `/setup`.
