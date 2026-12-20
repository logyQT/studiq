# EDU-DECK-01 — Hub fiszek (/edu/flashcards)

- id: EDU-DECK-01
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Talie i fiszki nauczyciela
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany teacher1@dev.local.

## Steps

1. Otwórz /edu/flashcards.
2. Sprawdź listę talii oraz filtry pod przyciskiem „Filtry” (wymiary „Moje” i „Grupy”).

## Expected result

- Tytuł „Talie fiszek” i jeden przycisk „Filtry”, którego wierszami są wymiary: „Moje” (własność) i „Grupy” (przypisanie do grup). Grupy otwierają się w panelu obok listy. Brak selecta zakresu i brak opcji „Udostępnione”.
- T1 widzi własne talie (O1G1T1, O2G1T1 zależnie od aktywnej organizacji) z awatarami udostępnionych grup: edytowalna talia ma przycisk „Usuń udostępnianie: … — grupa …”, a talia tylko do podglądu statyczną etykietę „Udostępniono grupie …”. Karty i lista nie pokazują licznika talii.
- Talie T2 (O1G2T2) widoczne zgodnie z regułami uprawnień (zanotuj – oczekiwane: tylko jeśli T1 ma dostęp organizacyjny).

## QA tenant fixture (reconciled)

The case was written against the legacy manual seed (`teacher1@dev.local`, password `pass`,
organizations WSB Merito / UE Wrocław, decks `O1G1T1` / `O2G1T1`). The suite version uses the
case's own tenant and never the legacy accounts.

- Profile: `content` (`__tests__/qa/profiles/EDU-DECK-01.json`) — one organization, one default
  group `G1`, and one account per account type: `manager` (org `admin`, group `teacher`),
  `teacher` (account type `educator`, org `teacher`), `student`.
- Seed: `bun scripts/qa-tenant.ts EDU-DECK-01 --fresh` — a fresh run suffix per independent
  run, so every run gets its own org/group/users from
  `tenantKey('qa/cases/EDU-DECK-01.md', 'EDU-DECK-01#<suffix>', 'qa-shared')` +
  `tenantId(key, entity)`. The spec reads the ids through `loadTenant('EDU-DECK-01')`.
- Content (created by the spec through the product API, idempotently):
  - one personal deck owned by the teacher — the `O1G1T1` analogue without a shared-group avatar;
  - one group deck owned by the teacher and shared to `G1` — the `O1G1T1` analogue with a
    shared-group avatar;
  - one group deck owned by the manager and shared to `G1` — the "content shared by another
    org member" analogue (`O1G2T2`), visible to the teacher only through the group read rule.
- The tenant seeder enrolls group members as group `member`; only a group `teacher` may share
  content to a group, so the spec promotes the teacher to group `teacher` through the manager's
  own roster endpoint (`PUT /api/v1/organization/groups/:id/members`) before creating the
  deck. That write is tenant-local and idempotent (the same endpoint `/manage/groups` uses).
- Not used: the second organization / active-org switch leg of the case (`O2G1T1`). A
  single-org tenant pins one active organization, so the deck set is asserted inside this
  tenant; org switching belongs to its own case.
- T2 bullet: the seeded educator holds the org Teacher role, whose `deck.read` scope is
  `group` (D29), so the manager's deck shared to `G1` is visible under „Wszystkie” and
  excluded by „Moje”. That is the permission-rule behavior asserted; no guess is encoded for
  a second teacher account.

## Observed 2026-11-20 (2b-3) — the roster is now declared

The `content` profile's default educator is a real Teacher since 2b-3 (the roster read in
D25 needs an org role that carries `group.manage`/`group.invite`), but this case's premise
is the opposite: an educator on the org **Member** role, whose `deck.read` is `group`, so
the manager's deck shared to `G1` is readable under „Wszystkie”. The spec now fails on the
default (two decks, not three), so the case declares its own roster instead:
`__tests__/qa/profiles/EDU-DECK-01.json` keeps `"profile": "content"` and adds `members` —
manager `admin`, educator `member`, student `member`, the same keys, account types, names,
ids and e-mails as before, with the default group `G1` and its membership unchanged. No
`groupTeachers`: the spec still promotes the educator to group `teacher` itself, through
the manager's roster endpoint, exactly as the step above describes. The assertions are
untouched.

## Observed 2026-11-22 (3d) — the Member workaround is retired

D29 moves the Teacher role's content `.read` keys to `group`, so the premise the 2b-3
workaround protected now holds for the real system role: `deck.read` is `group` for a
Teacher. `__tests__/qa/profiles/EDU-DECK-01.json` names `orgRole: "teacher"` again (the
default the 2b-3 note said failed), and the spec's explanatory comment cites the Teacher
role instead of the Member role. Assertions and steps are unchanged.

## Observed 2026-12-06 — the filter list gains the suspend row

The educator's `/edu/flashcards` renders the shared deck screen, so its „Filtry” control
now lists a third row, „Zawieszone” (`show_suspended`), beside „Moje” and „Grupy”: the
dedicated eye-icon toolbar button is gone for every account type. The test document's
step and expected result name only the first two rows; the spec asserts the third row and
that it drives `includeSuspended`. No other assertion changed.
