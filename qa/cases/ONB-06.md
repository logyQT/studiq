# ONB-06 — Student – dołączenie do klasy kodem (/setup)

- id: ONB-06
- priority: P2 ważny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Student – dołączenie do klasy, przełączanie organizacji
- prereqs: MGR-INV-01
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Student3 + świeże zaproszenie dla jego e-maila (MGR-INV-01 z rolą „member”).

## Prerequisite context

### MGR-INV-01 — Wysłanie zaproszenia z rolą

_Warunek wstępny: M1, WSB Merito (4/5 członków)._

1. Otwórz /manage/invites.
2. Wpisz e-mail invite1@example.com, wybierz rolę „member”.
3. Kliknij „Wyślij zaproszenia”.
4. W sekcji „Wyniki” kliknij „Kopiuj link”.

Expected:

- Toast „Wysłano 1 zaproszeń.”; w sekcji „Wyniki” plakietka „Sukces” i przycisk „Kopiuj link” (toast „Skopiowano!”).
- W tabeli „Wysłane zaproszenia” nowe zaproszenie ze statusem „Oczekujące”.
- W Inbucket brak wiadomości lub wiadomość z linkiem (zanotuj – jeżeli mail nie jest wysyłany, link kopiowany ręcznie).

## Steps

1. Wybierz „Dołącz do klasy” (lub otwórz `/setup?intent=join`).
2. Wklej kod zaproszenia i kliknij „Dołącz”.
3. Powtórz z niepoprawnym kodem.

## Expected result

- Poprawny kod → `POST /api/v1/setup/finalize` przyjmuje zaproszenie, ekran potwierdzenia prowadzi do `/app`, a przełącznik pokazuje nową organizację.
- Zły kod → „Ten kod jest nieprawidłowy albo wygasł. Sprawdź kod i spróbuj ponownie.”
- Wygasły kod → „To zaproszenie zostało już użyte albo wygasło. Poproś o nowy link.”
- Puste pole – przycisk nie wysyła żądania.

## Prerequisite context (tenant model)

The verbatim prerequisite names the legacy manual seed („Student3”) and the
MGR-INV-01 manual flow. The automated case owns a seeded tenant instead:

- **Tenant key**: `tenantKey('qa/cases/ONB-06.md', 'ONB-06 student joins a class with an invite code', 'qa-shared')`
  plus a per-run suffix (`QA_RUN_SUFFIX`, otherwise fresh). Every org/user/role id
  is `tenantId(key, entity)`.
- **Organization**: one org with the default group; the seeded `manager` is its
  `admin` (the MGR-INV-01 inviter).
- **Users** (password `Seed4Test!`): `manager` (manager), `student` (student,
  **no organization** — the „Student3” substitute), `outsider` (student, **no
  organization**, used only for the bad-code path).
- **Invites**: two `member` invitations minted by the `manager` through
  `POST /api/v1/organization/invites` — the same request MGR-INV-01 makes, so the
  inviter authority, role scope and expiry are real. One is live; the other is
  backdated to an expired `expires_at` for the „wygasły kod” path.
- **Profile**: no decks/banks/quizzes; this case only touches the join surface.
- The spec seeds the graph at run time with the shared helpers
  (`__tests__/helpers/tenant-seed.ts`) because a valid invite is single-use: an
  out-of-band `qa/.tenants/ONB-06.json` could not be reused across runs.

## Walk observations (slice 8, pl)

- An org-less student stays on `/app`; the standalone switcher shows „StudiQ /
  Osobiste”, and its menu holds the „Przestrzenie” header, the „StudiQ /
  Osobiste” row first, then one divider and „Dołącz do klasy”. The latter opens
  `/setup?intent=join`; the action step offers „Dołącz” and „Dalej”, and „Dalej”
  opens the join form „Masz zaproszenie?”.
- The join form has one field „Kod lub link zaproszenia” (`#setup-invite-code`)
  and the „Dołącz” submit button. Submitting an empty field stays local and sends
  no `/api/v1/setup/finalize` packet.
- Valid code → preview shows „Zaproszenie jest ważne.”, the organization, role
  and invited address; „Dołącz” sends one `/api/v1/setup/finalize` **200** packet,
  clears the handoff URL to `/setup`, renders „Gotowe. Miłej pracy.” and
  „Przejdź do nauki” opens `/app`. The switcher immediately shows the joined
  organization with role `member`.
- Unknown code `abc` → the preview `GET /api/v1/organization/invites?token=abc`
  answers `404`; the form shows the inline „Ten kod jest nieprawidłowy albo
  wygasł. Sprawdź kod i spróbuj ponownie.” with `aria-invalid="true"` and the
  entered value. An expired code previews as `410 GONE` and shows „To zaproszenie
  zostało już użyte albo wygasło. Poproś o nowy link.”; neither adds a membership.
