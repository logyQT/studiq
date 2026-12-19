# AUT-17 — Nauczyciel → trasy innych ról

- id: AUT-17
- priority: P1 krytyczny
- module: AUT – Uwierzytelnianie i sesja
- section: Ochrona tras – macierz ról
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany teacher1.

## Steps (reconciled with ADR-0015 §7.1, §14.1 and ADR-0016 §4.9)

1. Otwórz /app, /app/flashcards, /manage, /manage/roles, /setup.

## Expected result

- Trasy obszarów (`/app`, `/app/flashcards`, `/manage`, `/manage/roles`) ładują się (`200`, adres bez zmian), a widoczne dane wynikają z uprawnień aktywnej organizacji.
- `/setup` jest trasą tylko dla zalogowanych; nauczyciel z organizacją widzi ekran potwierdzenia „Gotowe. Miłej pracy.”.
- Usunięta podtrasa onboardingu managera zwraca `404`, bez przekierowania na `/dashboard`; panel innej roli nie pojawia się po nawigacji.

## Kontrakt po ADR-0015 §7.1 i §14.1 (phase 6) oraz ADR-0016 §4.9

- **Trasy obszarów (`/app`, `/app/flashcards`, `/manage`, `/manage/roles`) nie
  przekierowują** — link jest nawigacją, a granicą jest API (§7.1). Nauczyciel
  otwierający `/manage` dostaje stronę (`200`, adres bez zmian); jego odczyty
  decydują, co jest widoczne.
- **`/setup` jest trasą auth-only** z `allowUntyped` (ADR-0016 §4.2) i nie ma
  wyjątku osobowego; nauczyciel z organizacją widzi potwierdzenie „Gotowe. Miłej
  pracy.”, a nie krok wyboru roli.
- **Usunięte podtrasy onboardingu zwracają `404`** dla zalogowanego nauczyciela;
  nie ma już osobowego przekierowania na `/dashboard`.
- Karta „brak dostępu” i ukrywanie pozycji menu to warstwa wizualna bramki
  obszaru — osobny przypadek QA; ten scenariusz pinuje załadowanie tras i brak
  panelu innej roli po nawigacji.

## Suite seed — tenant model (reconciled)

The case was generated against the legacy manual seed (`teacher1@dev.local`,
password `pass`, teacher of WSB Merito/UE Wrocław). The suite version uses the
case's own tenant instead, and `content` is exactly the state the case needs: one
organization whose educator has **already onboarded**, which is what the
`/setup` parenthetical asks about.

- Case tenant (deterministic):
  `tenantKey('qa/cases/AUT-17.md', 'AUT-17#<run>', 'qa-shared')`
  → `AUT-17.md::AUT-17#<run>::qa-shared`
- Seed: `bun scripts/qa-tenant.ts AUT-17 --profile content --fresh` against the
  shared Supabase (profile also declared in `__tests__/qa/profiles/AUT-17.json`). It
  creates an organization, its manager/teacher/student and a default group
  (`seed-<role>-<hash>@dev.local`, password `Seed4Test!`), all derived from the
  tenant key through `tenantId`. `--fresh` gives every independent run its own
  suffix, so runs never share an account. The spec reads the tenant from
  `qa/.tenants/AUT-17.json`; it never creates tenant accounts itself.
- The seeded educator carries the **`teacher` org role** in its tenant org
  (`content` profile), which is what the landing reads: since ADR-0015 §7.1 the
  area comes from the active org's permissions (`group.manage` / `group.invite` /
  `group.member.manage` → `/edu`), not from the JWT `account_type`. A `member`-role
  educator would land on `/app`, so the spec's `waitFor: /\/edu$/` also pins the
  seeded role.
- Spec: `__tests__/qa/AUT/AUT-17.spec.ts`, run with
  `bunx playwright test -c __tests__/qa/playwright.qa.config.ts __tests__/qa/AUT/AUT-17.spec.ts --workers=1`,
  baseURL `http://localhost:3010`.
- Isolation: the spec only reads its own tenant (teacher + manager of the same
  tenant, its org list) and writes nothing. No global admin setting, feature flag,
  plan row, platform stat, singleton row or another worker's tenant is touched.

## Observed during the suite walk (slice 8, shared app)

- With an educator session, `/app`, `/app/flashcards`, `/manage` and `/manage/roles`
  answer `200` and keep their URL; the dashboard breadcrumb reads „Panel
  Nauczyciela”, and the educator sidebar has no `/app/study/learn`,
  `/manage/members` or `/manage/roles` link.
- `GET /setup` is `200` and renders „Gotowe. Miłej pracy.”; the first-run action
  step is not shown because the teacher already belongs to an organization.
- The deleted manager onboarding subroute answers `404` for the educator both via
  `GET` and as a document; there is no persona redirect to `/dashboard`.
- Adjacent paths, same surface:
  - the manager direction is symmetric: `/app`, `/app/flashcards` and `/edu` all
    load for the tenant manager (`200`), whose own dashboard is `/manage`;
  - without a session the same paths (including `/setup`) answer
    `307` + `Location: /login?next=<path>` and the browser shows the real login
    form („Witaj ponownie”), i.e. the areas stay behind auth.
- Nothing global is involved: the area rules come from `routeRules`
  (`packages/server/src/config/routes.config.ts`) and the landing's area from the
  active org's permission map, so plans, feature flags and admin settings cannot
  flip the result.
