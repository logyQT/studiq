# AUT-02 — Rejestracja nauczyciela i managera

- id: AUT-02
- priority: P2 ważny
- module: AUT – Uwierzytelnianie i sesja
- section: Rejestracja
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Brak sesji.

## Steps (reconciled with ADR-0016 §4.5)

1. Zarejestruj konto „Test Nauczyciel” (test.teacher01@example.com, Haslo1234).
2. Zarejestruj konto „Test Manager” (test.manager01@example.com, Haslo1234).
3. Aktywuj oba konta linkami z Inbucket i zaloguj się na każde.
4. Na `/setup` wybierz dla nauczyciela „Prowadzę zajęcia”, a dla managera
   „Zarządzam instytucją”.

## Expected result

- Rejestracja pyta tylko o imię i nazwisko, e-mail i hasło; nie ma wyboru typu konta.
- Po aktywacji konto jest nietypowane i trafia na `/setup` z ekranem „Wybierz, jak korzystasz ze StudiQ.” („Prowadzę zajęcia”, „Uczysz się”, „Zarządzam instytucją”).
- Nauczyciel po wyborze „Prowadzę zajęcia” widzi ekran akcji z kartą „Utwórz swoją przestrzeń”; manager po wyborze „Zarządzam instytucją” widzi kartę „Utwórz przestrzeń”.
- `account_type` jest zapisywany dopiero przez `POST /api/v1/setup/finalize` i odświeżenie sesji; sam token po rejestracji nie zawiera persony (ADR-0016 §4.5).

## Suite seed — tenant model (reconciled)

The case was written against the legacy manual seed (`test.teacher01@example.com`,
`test.manager01@example.com`). A registration case has no pre-existing account by
definition, so the suite tenant contributes only the deterministic, run-suffixed
identity; the two accounts are created by the spec through `/register`:

- Case tenant (deterministic): `tenantKey('qa/cases/AUT-02.md', 'AUT-02#<run>', 'qa-shared')`.
- Seed: `bun scripts/qa-tenant.ts AUT-02 --profile bare --fresh` against the shared
  Supabase. `bare` is the no-organisation, first-run shape; nothing is created beyond
  the tenant itself. A **fresh run suffix per independent run** keeps the registrations
  new (the run itself creates the accounts).
- Accounts: both addresses are derived from the tenant key —
  `qa+<shortHash(key)>-educator@test.local` and `qa+<shortHash(key)>-manager@test.local`
  — with the case's password `Haslo1234`. No shared account is reused and no
  hard-coded UUID appears in the spec.
- Activation: the confirmation mail is read from the shared stack's mail catcher
  (`__tests__/helpers/mailpit.ts`, filtered to this run's own address) and the link is
  replayed against `QA_APP_URL`.
- Spec: `__tests__/qa/AUT/AUT-02.spec.ts`, project `__tests__/qa/playwright.qa.config.ts`, baseURL
  `http://localhost:3010`.
- Isolation: the two fresh accounts own no organisation, group or content, and the
  spec only reads `GET /api/v1/auth/me`, `GET /api/v1/me/orgs` and
  `GET /api/v1/setup/state`. Nothing global (admin settings, feature flags, plans,
  singletons) is touched.

## Observed during the suite walk (slice 8, shared app, pl)

- `/register` jest publiczne i ma nagłówek „Utwórz konto”, pola „Imię i Nazwisko”,
  „Adres e-mail” i „Hasło” oraz przycisk „Zarejestruj się”; brak kontrolki wyboru
  typu konta.
- Wysłanie zwraca `202` (`SUCCESS_ACTIVATION_LINK_SENT`) i pokazuje kartę „Konto
  zostało utworzone” / „Link aktywacyjny został wysłany. Sprawdź swoją skrzynkę
  e-mail.” bez tworzenia sesji.
- Po otwarciu linku potwierdzającego konto jest zalogowane, ale nietypowane
  (`GET /api/v1/me/orgs` → `401`, `GET /api/v1/setup/state` → `accountType: null`)
  i trafia na `/setup` z ekranem „Wybierz, jak korzystasz ze StudiQ.”.
- Wybór „Prowadzę zajęcia” → nagłówek „Przygotuj swoją przestrzeń.” i karta
  „Utwórz swoją przestrzeń”; wybór „Zarządzam instytucją” → ten sam ekran z kartą
  „Utwórz przestrzeń”. Ponowne zalogowanie na nietypowane konto wraca na `/setup`
  z ekranem wyboru roli.
- Sam token po aktywacji nie ma jeszcze `account_type`; personę zapisuje dopiero
  pakiet `POST /api/v1/setup/finalize` (poza zakresem tego scenariusza).
