# AUT-18 — Manager → trasy innych ról

- id: AUT-18
- priority: P1 krytyczny
- module: AUT – Uwierzytelnianie i sesja
- section: Ochrona tras – macierz ról
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany manager@dev.local.

## Steps (reconciled with ADR-0015 §7.1, §14.1 and ADR-0016 §4.9)

1. Otwórz /app, /edu, /edu/assignments, /setup.
2. Spróbuj otworzyć usuniętą podtrasę onboardingu managera.

## Expected result

- Trasy obszarów (`/app`, `/edu`, `/edu/assignments`) ładują się (`200`, adres bez zmian); granicą jest API.
- `/setup` jest trasą tylko dla zalogowanych; manager z organizacją widzi ekran potwierdzenia „Gotowe. Miłej pracy.”.
- Usunięta podtrasa onboardingu managera zwraca `404` zarówno dla managera, jak i dla nauczyciela; nie ma przekierowania osobowego.

## Kontrakt po ADR-0015 §7.1 i §14.1 (phase 6) oraz ADR-0016 §4.9

- **Trasy obszarów (`/app`, `/edu`, `/edu/assignments`) nie przekierowują** —
  manager dostaje stronę (`200`, adres bez zmian); granicą jest API (§7.1).
- **`/setup` jest trasą auth-only** z `allowUntyped` (ADR-0016 §4.2); manager z
  organizacją widzi potwierdzenie „Gotowe. Miłej pracy.”, a nie krok wyboru roli.
- **Usunięta podtrasa onboardingu managera zwraca `404`** dla managera i
  nauczyciela — nie jest stroną ani przekierowaniem osobowym.

## Suite seed — tenant model (reconciled)

The case was written against the legacy manual seed (`manager@dev.local`, `pass`). The
suite never signs in as a legacy account; it uses the case's own isolated tenant:

- Tenant key: `tenantKey('qa/cases/AUT-18.md', 'AUT-18#<run>', 'qa-shared')` — every id
  (organization, default group, users) is an RFC-4122 UUIDv5 derived from that key.
- Seed: `bun scripts/qa-tenant.ts AUT-18 --profile content --fresh` against the shared
  Supabase (`qa/env.json` → `http://localhost:54421`). The profile is declared once in
  `__tests__/qa/profiles/AUT-18.json`, so the CI seeder (`bun scripts/qa-tenant.ts AUT-18`)
  builds the same tenant. `content` creates one organization with a manager (admin), an
  educator, a student and the default group — the manager is the subject of the case, and
  the educator is the adjacent branch for the deleted subroute.
- Accounts: `tenant.users.manager` replaces `manager@dev.local`; `tenant.users.teacher` is
  the control. Both use the seeded password `Seed4Test!` from `tenant-seed.ts`, never
  `pass`.
- `--fresh` gives every independent run a new run suffix, so each run owns a brand-new
  tenant while every id stays derived from `qa/.tenants/AUT-18.json`; the spec contains no
  hard-coded UUID.
- Spec: `__tests__/qa/AUT/AUT-18.spec.ts`, project `__tests__/qa/playwright.qa.config.ts`, baseURL
  `http://localhost:3010`.
- Isolation: the spec writes nothing — it only opens pages and reads `GET
/api/v1/auth/me`. It never submits the organization form, so no organization, member or
  plan row is created. No global admin setting, feature flag, plan, platform stat or
  singleton row is read or written.

## Observed during the suite walk (slice 8, shared app)

- Signed in as the tenant manager (`app_metadata.account_type = manager`), `GET /app`,
  `GET /edu` and `GET /edu/assignments` are served as pages (`200`, URL preserved,
  dashboard shell rendered) — the area rules are auth-only.
- `GET /setup` is `200` for the manager and renders the confirmation „Gotowe. Miłej
  pracy.”; the first-run action step is absent.
- The deleted manager onboarding subroute answers `404` for the manager, both as a
  `GET` and as a document, with no `Location` header. As the tenant educator it also
  answers `404`, while `GET /setup` remains `200` and shows the confirmation. This pair
  proves the deleted route is gone rather than persona-gated.
