# AUT-16 — Student → trasy innych ról

- id: AUT-16
- priority: P1 krytyczny
- module: AUT – Uwierzytelnianie i sesja
- section: Ochrona tras – macierz ról
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany student1.

## Steps (reconciled with ADR-0015 §7.1, §14.1 and ADR-0016 §4.9)

1. Otwórz /edu, /edu/assignments, /manage, /manage/members, /setup.

## Expected result

- Trasy obszarów (`/edu`, `/edu/assignments`, `/manage`, `/manage/members`) ładują się (`200`, adres pozostaje), a dane panelu są niedostępne — granicą jest API.
- `/setup` jest trasą tylko dla zalogowanych: student z organizacją widzi ekran potwierdzenia „Gotowe. Miłej pracy.”.
- Usunięte podtrasy onboardingu zwracają `404` dla zalogowanego użytkownika, bez przekierowania osobowego na `/dashboard`.

## Kontrakt po ADR-0015 §7.1 i §14.1 (phase 6) oraz ADR-0016 §4.9

- **Trasy obszarów (`/edu`, `/edu/assignments`, `/manage`, `/manage/members`) nie
  przekierowują.** Link jest nawigacją, granicą jest API: strona ładuje się
  (`200`, adres pozostaje), a dane panelu są niedostępne — `GET
/api/v1/teacher/assignments` → `403 FORBIDDEN`, `GET /api/v1/organization/members`
  → `200 {"success":true,"data":[]}` albo `403` (D25), `GET /api/v1/stats/teacher`
  → `200` z własnymi (pustymi) statystykami albo `403`. To jest wymóg §14.1 dla
  zakładki: strona ma się **załadować**, a nie przekierować ani zwrócić 404.
- **Żądanie RSC routera klienta też nie dostaje przekierowania autoryzacyjnego.**
  Next kanonikalizuje „nagie” żądanie RSC `307` na **tę samą** ścieżkę z
  `?_rsc` (własny cache-buster frameworka), a ten kanoniczny URL odpowiada
  `200`. Asercja pinuje więc „jedyny skok zostaje na trasie” — nigdy `/login`
  ani `/setup` — plus `200` na kanonicznym URL.
- **Trasy onboardingowe nie mają wyjątków osobowych.** `/setup` jest auth-only z
  `allowUntyped` (ADR-0016 §4.2); usunięte podtrasy onboardingu nie istnieją i dla
  zalogowanego konta odpowiadają `404`.
- Warstwa wizualna (karta „Brak dostępu w tej organizacji” + przełącznik
  organizacji, ukrycie pozycji menu) ma osobny przypadek QA; ten scenariusz pinuje
  załadowanie trasy i granicę API.

## Suite seed — tenant model (reconciled)

The case was written against the legacy manual seed (`student1@dev.local`), but it
needs no seeded content — only a student session and, for the regression paths, the
same tenant's teacher and manager. It therefore runs against the case's own tenant:

- Case tenant (deterministic):
  `tenantKey('qa/cases/AUT-16.md', 'AUT-16#<run>', 'qa-shared')`, with
  `tenantId(key, …)` for the org, group and accounts.
- Seed: `bun scripts/qa-tenant.ts AUT-16 --profile content --fresh` against the
  shared Supabase (`__tests__/qa/profiles/AUT-16.json` declares the `content` profile
  for the CI seeder). The profile gives this tenant an org with a manager, a
  teacher and a student; all three are used, and none of them is shared with
  another case. A **fresh run suffix per independent run** keeps the tenant
  isolated while every id stays deterministic.
- Accounts: `seed-student-<shortHash>@dev.local`,
  `seed-educator-<shortHash>@dev.local` and `seed-manager-<shortHash>@dev.local` /
  `Seed4Test!` from the fixture; no legacy `@dev.local` manual account and no shared
  `pass` password appears in the spec.
- Spec: `__tests__/qa/AUT/AUT-16.spec.ts`, project `__tests__/qa/playwright.qa.config.ts`,
  baseURL `http://localhost:3010`.
- Isolation: the spec only reads (`POST /api/v1/auth/login`, `GET /api/v1/auth/me`,
  `GET /api/v1/teacher/assignments`, `GET /api/v1/organization/members`,
  `GET /api/v1/stats/teacher`) and navigates pages inside its own tenant. It never
  mutates admin settings, feature flags, plans, singletons or another worker's
  tenant, and it needs no seeded deck, question or assignment.

## Observed during the suite walk (slice 8, shared app)

- Student z własną organizacją: `/edu`, `/edu/assignments`, `/manage`,
  `/manage/members` odpowiadają `200` i zachowują adres (razem z żądaniem RSC).
  `GET /api/v1/teacher/assignments` → `403 FORBIDDEN`;
  `GET /api/v1/organization/members` → `200 {"success":true,"data":[]}` (lub
  `403`); `GET /api/v1/stats/teacher` → `200` z pustymi własnymi statystykami lub
  `403`.
- `GET /setup` → `200`; strona renderuje ekran potwierdzenia „Gotowe. Miłej pracy.”
  i nie pokazuje kroku wyboru roli.
- Usunięte podtrasy onboardingu zwracają `404` dla zalogowanego studenta, zarówno
  przez `GET`, jak i jako dokument; nie ma przekierowania na `/dashboard` ani `/app`.
- `/app/join` nie ma już strony dołączania: łapacz `/app` zwraca HTTP `200` z panelem
  404 studenta („404”, „No to niezłe combo...”), a stary formularz `#token` i pole
  `/setup` (`#setup-invite-code`) są nieobecne.
- Kontrola ról: nauczyciel tenanta nadal otwiera `/edu/assignments` (`200`), a
  manager `/manage/members` (`200`) z własną listą członków.
