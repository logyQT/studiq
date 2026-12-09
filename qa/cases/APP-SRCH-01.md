# APP-SRCH-01 — Paleta poleceń – wyszukiwanie fiszek i otwarcie talii

- id: APP-SRCH-01
- priority: P2 ważny
- module: APP – Powłoka aplikacji (paleta poleceń)
- section: Paleta poleceń (Ctrl+K)
- prereqs: none (self-contained tenant — see Seed)
- source: #1789 (paleta poleceń)

## Prerequisite (verbatim)

Zalogowany student z co najmniej jedną talią i fiszką.

## Seed (QA-suite)

- Tenant: domyślny profil `content` (brak pliku profilu),
  `bun scripts/qa-tenant.ts APP-SRCH-01 --fresh`; the spec reads it through
  `loadTenant()` and logs in as `users.student`.
- Accounts: the tenant's `student` (`loginAs(page, tenant, 'student')`); no legacy
  or manual account is used.
- Content (built through the flashcard API, never a shared row): one deck whose
  name does **not** contain the query — `Talia komórki APP-SRCH-01 <locale>` — with
  one card whose front does (`Mitochondrium wytwarza ATP`), and a second deck with
  its own card (`Stolica Polski to Warszawa`) so a nonsense query has rows to miss.
  A re-run deletes only decks carrying the case prefix.
- Both locales run the same case: the Polish UI asserts `Brak wyników`, the
  English UI (`NEXT_LOCALE=en`) asserts `No results`.

## Steps

1. Zaloguj się jako student i otwórz ekran panelu (`/app`).
2. Naciśnij `Ctrl+K`.
3. Wpisz frazę z treści fiszki, której nie ma w nazwie talii: `mitochondrium`.
4. Naciśnij `Esc`, a następnie ponownie `Ctrl+K`.
5. Wpisz ponownie `mitochondrium`.
6. Naciśnij `Enter`.
7. Naciśnij `Ctrl+K` i wpisz ciąg bez wyników: `zzzqqqxyz`.

## Expected result

- `Ctrl+K` otwiera paletę z polem wyszukiwania. Po debounce (300 ms) lista pokazuje
  dokładnie jeden wiersz: nagłówek grupy to przód fiszki („Mitochondrium wytwarza
  ATP”), a wiersz to nazwa talii („Talia komórki APP-SRCH-01 pl”) — mimo że nazwa
  talii nie zawiera szukanej frazy. Wyszukiwanie obejmuje treść fiszki, nie nazwę
  talii, a paleta nie filtruje wyniku API po własnym identyfikatorze wiersza.
- `Esc` zamyka paletę. Po ponownym `Ctrl+K` pole jest puste, a lista nie pokazuje
  żadnego wiersza — zamknięcie czyści zapytanie, więc poprzednie wyniki nie wracają.
- Ponowne wpisanie frazy pokazuje ten sam wiersz. `Enter` otwiera stronę talii
  `/app/flashcards/<deckId>` i ładuje ją: nagłówek strony to nazwa talii, brak
  strony 404 i braku komunikatu „Nie znaleziono talii”.
- Ciąg bez wyników (`zzzqqqxyz`) pokazuje komunikat pustego stanu „Brak wyników”
  (angielski interfejs: „No results”).

Kolejność kroków 4–6 jest istotna: `Enter` aktywuje wiersz i zamyka paletę, a strona
talii montuje powłokę od nowa. Reset zapytania sprawdza się więc przed nawigacją,
na palecie, która pozostała zamontowana.
