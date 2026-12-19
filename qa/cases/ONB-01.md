# ONB-01 — Nauczyciel bez organizacji → /setup

- id: ONB-01
- priority: P2 ważny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Nauczyciel – konfiguracja klasy
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany test.teacher01@example.com (bez organizacji).

## Steps

1. Po zalogowaniu obserwuj adres.
2. Sprawdź ekran „Przygotuj swoją przestrzeń.”.

## Expected result

- Automatyczne przekierowanie na `/setup`.
- Widoczne akcje „Utwórz swoją przestrzeń” (przycisk „Dalej”) i „Dołącz” (zaproszenie).
- Próba wejścia na `/edu` przekierowuje z powrotem na `/setup` (przekierowanie po stronie klienta).

## Suite seed — tenant model (reconciled)

The case was generated against the legacy manual seed (`test.teacher01@example.com`,
no organisation). The suite version needs exactly that shape — a signed-in educator
who belongs to **no** organisation — so it uses the `bare` tenant profile instead of
the default `content` one:

- Case tenant (deterministic):
  `tenantKey('qa/cases/ONB-01.md', 'ONB-01', 'qa-shared')` → `ONB-01.md::ONB-01::qa-shared`
- Seed: `bun scripts/qa-tenant.ts ONB-01 --profile bare` against the shared Supabase.
  It creates one educator (`seed-educator-<hash>@dev.local`, password `Seed4Test!`),
  no organisation, no group and no content. The spec reads the account from
  `qa/.tenants/ONB-01.json`; it never creates accounts itself.
- Spec: `__tests__/qa/ONB/ONB-01.spec.ts`, project `__tests__/qa/playwright.qa.config.ts`,
  baseURL `http://localhost:3010`.
- Isolation: the tenant owns no org, group, deck, bank or quiz row, and the spec
  only reads (`GET /api/v1/me/orgs`, page navigations). Nothing global or singleton
  is touched, so no other case can observe or invalidate this one.

## Observed during the suite walk (slice 8, pl)

- Logging in through `/login` with the bare educator ends on `/setup`: the proxy
  307s an authenticated visitor to the neutral `/dashboard`, whose landing waits
  for `/me/orgs` to settle empty, applies the staff onboarding rule and replaces
  the URL with `/setup` on the client. `/login` itself names no area.
- `/setup` shows the action step in Polish: `<h1>` „Przygotuj swoją przestrzeń.”,
  description „Zacznij od własnej przestrzeni albo dołącz do istniejącej.”, the
  primary card „Utwórz swoją przestrzeń”, the secondary action „Dołącz” and the
  primary button „Dalej”. The shell header carries sign-out only.
- Opening `/edu` directly renders the teacher shell briefly and then replaces the
  URL with `/setup` on the client (the layout's onboarding redirect); the action
  step stays usable.
- „Dalej” opens the create form „Nazwij swoją pierwszą klasę.”; „Wstecz” returns
  to the action step; „Dołącz” opens the join form „Masz zaproszenie?”.
