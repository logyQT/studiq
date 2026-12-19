# NFR-02 — Zmiana języka (PL ⇄ EN)

- id: NFR-02
- priority: P1 krytyczny
- module: NFR – Wymagania niefunkcjonalne i międzyobszarowe
- section: Język i motyw
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany użytkownik.

## Steps

1. Na komputerze otwórz menu użytkownika (avatar w nagłówku albo menu w pasku bocznym). Jest w nim
   **jeden** wiersz „Język” z polem wyboru po prawej („🇵🇱 Polski ⌄”) i wiersz „Motyw” z
   przełącznikiem trzech pozycji (Jasny · System · Ciemny). Nie ma osobnych pozycji
   „Polski” / „English”.
2. Kliknij pole wyboru języka: rozwija się lista (bez pola wyszukiwania) z flagą, nazwą języka
   w nim samym i — szarym — nazwą w języku interfejsu („English · angielski”); aktualny język ma
   ✓. Wybierz „English” kliknięciem albo klawiszami (Enter → strzałka → Enter). Menu zostaje
   otwarte.
3. Wybierz z powrotem „Polski”.
4. Powtórz na stronach publicznych, np. na `/pricing`: w stopce to samo pole wyboru
   („Język: Polski”).
5. Na wąskim ekranie (390×844), w panelu bocznym aplikacji: przycisk konta na dole otwiera panel
   wysuwany od dołu; wiersz „Język” przechodzi do widoku „‹ Język” z polem „Szukaj języka lub
   kodu…”. Wpisz `ang`, `en`, `pol` (wyniki tylko pasujące od początku słowa), potem `zzz`
   („Brak pasującego języka”) i wyczyść pole przyciskiem ✕. Wybierz „English” — widok wraca do
   menu, panel zostaje otwarty, a wiersz pokazuje „English”.
6. Na wąskim ekranie w menu hamburger na stronach publicznych wybierz język w stopce panelu:
   przycisk z flagą i nazwą języka („Język: Polski”) otwiera nad sobą listę języków bez pola
   wyszukiwania; po wybraniu języka strona przełącza się w miejscu, lista się zamyka, a fokus
   wraca **na ten przycisk**.
7. Przełącz język na głębokiej podstronie (np. `/app/stats/content`) i sprawdź adres oraz pozycję
   przewinięcia; następnie odśwież stronę (F5).

## Expected result

- Język jest **jednym, opisanym kontrolnym elementem** („Język” + aktualna nazwa), a nie dwoma
  osobnymi pozycjami menu. Flaga jest dekoracyjna, nazwa języka jest zawsze widoczna i nie jest
  tłumaczona przez tłumacza przeglądarki.
- Na komputerze wybór to zwykłe pole wyboru bez wyszukiwania; w panelu konta w aplikacji (ekrany
  dotykowe) język ma pole wyszukiwania (po nazwie własnej, nazwie w języku interfejsu i kodzie,
  bez znaczenia wielkości liter i polskich znaków); przy braku dopasowania widać „Brak pasującego
  języka”. Lista w menu publicznym nie ma pola wyszukiwania.
- Po wybraniu języka treść zmienia się **bez przeładowania strony** (w tym karty talii i banków
  pytań): adres i pozycja przewinięcia pozostają. Ciasteczko `NEXT_LOCALE` jest ważne rok.
- Zmiana języka jest komunikowana czytnikowi ekranu **raz**, w języku, w którym użytkownik czytał
  stronę.
- Na telefonie panel wysuwany od dołu ma własne miejsce i nie zasłania nawigacji; pole
  wyszukiwania przyjmuje fokus i tekst.
- Wersja angielska nie zawiera polskich fragmentów, a polska – angielskich; dialog
  Statystyki na liście talii ma przetłumaczony tytuł i metrykę („Statystyki talii” /
  „Fiszki” ⇄ „Deck stats” / „Flashcards”) i pokazuje liczbę fiszek z API.
- Język jest zapamiętany po ponownym logowaniu i po odświeżeniu strony.

## QA tenant fixture (reconciled)

The case was written against the legacy manual seed (`student1@dev.local`, password `pass`).
The suite version uses the case's own tenant and never the legacy accounts.

- Profile: `content` (`__tests__/qa/profiles/NFR-02.json`) — one organization, the default group
  `G1`, and one account per account type: `manager`, `teacher`, `student`.
- Seed: `bun scripts/qa-tenant.ts NFR-02 --fresh` — a fresh run suffix per independent run, so
  every run gets its own org/group/users from
  `tenantKey('qa/cases/NFR-02.md', 'NFR-02#<suffix>', 'qa-shared')` + `tenantId(key, entity)`.
  The spec reads the ids and credentials through `loadTenant('NFR-02')`.
- The signed-in user is the tenant's `student` (the case's prerequisite is only „logged in”;
  the student panel is the smallest surface that shows the user menu, plural counters and the
  login form after a logout).
- Content (created by the spec through the product API, idempotently): three personal decks
  with exactly 1, 2 and 5 flashcards, owned by the student — the Stats-dialog count check.
  Each run deletes and recreates only its own three decks, so a reused tenant never
  accumulates cards and the student's Free limits stay untouched.
- Public leg (step 2): the landing page footer toggle needs no session and no tenant rows; the
  spec visits it in a fresh browser context (no `NEXT_LOCALE` cookie), so the default `pl`
  render is deterministic.
- `apps/admin` leg (step 2): **N/A** — `apps/admin` is an internal tool outside QA scope
  and has no language switcher (its i18n only reads `NEXT_LOCALE`). There is nothing to
  repeat there.
- Not used: global admin settings, feature flags, plan rows/catalogues, platform stats,
  singleton rows or another tenant.

## Walk observations (shared app, pl ⇄ en)

> Recorded against the previous switcher (two „Polski” / „English” menu rows, full page reload),
> before #634 / #635. The current behaviour is described in **Steps** and **Expected result**.

- User menu (sidebar, bottom): „Polski” / „English” each carry a globe icon; the active one
  shows a `lucide-check` ✓ on the right. Choosing a language writes
  `NEXT_LOCALE=<lang>; path=/; max-age=31536000` (365 days) and calls
  `window.location.reload()` — `performance.navigation.type` is `reload` afterwards.
- After the reload the whole dashboard chrome switches: sidebar groups
  („Główne / Nauka / Treści / Statystyki” ↔ „Main / Study / Content / Statistics”), links
  („Przegląd, Fiszki, Tematy, Pytania…” ↔ „Overview, Flashcards, Topics, Questions…”),
  breadcrumb („Moja Nauka” ↔ „My Learning”), h1 greeting („Cześć,” ↔ „Hello,”) and every
  user-menu item („Wybierz plan, Konto, Płatności, Motyw, Wyloguj się” ↔
  „Upgrade, Account, Billing, Theme, Logout”).
- Public landing page: the footer „Language” button switches the hero
  („Tylko to, co musisz umieć.” ↔ „Learn Smarter, Not Harder”) and footer links
  („Funkcje / Cennik / Kontakt / Polityka prywatności / Regulamin” ↔
  „Features / Pricing / Contact / Privacy Policy / Terms of Service”). This toggle uses
  `router.refresh()`, so the URL stays `/` and the document is not reloaded; the active
  language is marked in bold instead of ✓ (the ✓ is the user-menu indicator).
- Stats dialog on `/app/flashcards`: title and metric switch in place („Statystyki talii” /
  „Fiszki” ⇄ „Deck stats” / „Flashcards”) and the count matches the deck's flashcards
  (1, 2 and 5). Cards themselves show no counters.
- Persistence: the cookie survives logout (`POST /api/v1/auth/logout` does not clear it), so
  `/login` renders in the chosen language and a fresh form sign-in lands on the dashboard in
  that same language; a reload keeps it.
- Language names „Polski”/„English” are intentionally shown in their own language in both
  locales; they are not treated as foreign fragments.
- Observation for triage (not asserted): the org switcher prints the org role **display name**
  straight from the database, and the seeded default is English („Member”, „Admin”,
  „Teacher”), so the Polish page shows „Member” under the org name. That is tenant data, not
  locale copy — a manager can rename roles. Likewise `packages/ui` keeps a few hardcoded
  English accessibility strings (`aria-label`/`sr-only` „Toggle Sidebar”, the command-palette
  „Command Palette” / „Search for a command to run…”), which are not part of the localized
  copy surface this case checks. Both are pre-existing i18n gaps outside NFR-02's steps; they
  should be triaged separately rather than encoded as expectations here.
