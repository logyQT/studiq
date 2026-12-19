# ONB-03 — Dołączenie nauczyciela do istniejącej organizacji kodem

- id: ONB-03
- priority: P2 ważny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Nauczyciel – konfiguracja klasy
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Kod/token zaproszenia z MGR-INV (rola „teacher”); konto nauczyciela bez organizacji.

## Steps

1. Na `/setup` wybierz „Dołącz”.
2. Wklej kod zaproszenia w polu „Kod lub link zaproszenia”.
3. Sprawdź podgląd „Zaproszenie jest ważne.” i kliknij „Dołącz”.
4. Powtórz z nieprawidłowym kodem „abc”.

## Expected result

- Poprawny kod → podgląd nazwy organizacji i roli, po akceptacji ekran potwierdzenia i przejście do panelu `/edu` z organizacją w przełączniku.
- Zły kod → „Ten kod jest nieprawidłowy albo wygasł. Sprawdź kod i spróbuj ponownie.”

## Prerequisite context (tenant model)

The verbatim prerequisite names the legacy manual seed. The automated case owns a
seeded tenant instead:

- **Tenant key**: `tenantKey('qa/cases/ONB-03.md', 'ONB-03 join an existing organization with an invite code', 'qa-shared')`
  plus a per-run suffix (`QA_RUN_SUFFIX`, otherwise fresh). Every org/user/role id is
  `tenantId(key, entity)`.
- **Organization**: one org with the default group; the seeded manager is its `admin`.
- **Users** (password `Seed4Test!`): `manager` (manager), `invitee` (educator, **no
  organization**), `outsider` (educator, **no organization**, used only for the bad-code
  path).
- **Invite**: one live invitation for `invitee`, role `teacher`, minted by the `manager`
  through `POST /api/v1/organization/invites` — the same request MGR-INV makes, so the
  inviter authority, the role scope and the 7-day expiry are real.
- **Profile**: `bare` (no decks/banks/quizzes); this case only touches the onboarding
  surface.
- The spec seeds the graph at run time with the shared helpers
  (`__tests__/helpers/tenant-seed.ts`) because a valid invite is single-use: an
  out-of-band `qa/.tenants/ONB-03.json` could not be reused across runs.

## Walk observations (slice 8, pl)

- Login as the org-less educator lands on `/setup` („Przygotuj swoją przestrzeń.”):
  `/login` sends the session to the neutral `/dashboard`, whose landing sees the
  settled empty org list and replaces the URL with `/setup`.
- The join step is the `/setup` form: `Masz zaproszenie?` with field „Kod lub link
  zaproszenia” (`#setup-invite-code`) and the „Dołącz” submit. The default group `G1`
  comes with the org, so a live code previews a real organization.
- Valid code → preview card showing the organization name, role `teacher` and the
  „Dołącz” button; accepting sends one `POST /api/v1/setup/finalize` and renders
  „Gotowe. Miłej pracy.”.
- „Przejdź do prowadzenia” pushes `/edu`; the sidebar switcher shows the organization
  and `Teacher`, and `/setup` afterwards renders the confirmation.
- Invalid code `abc` → the preview refuses and the inline alert says „Ten kod jest
  nieprawidłowy albo wygasł. Sprawdź kod i spróbuj ponownie.”; the field keeps its
  value and the membership list stays empty.
