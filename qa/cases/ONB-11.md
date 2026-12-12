# ONB-11 — Osobista przestrzeń po dołączeniu do organizacji

- id: ONB-11
- priority: P1 krytyczny
- module: ONB – Onboarding, organizacje i zaproszenia
- section: Osobisty zakres członka organizacji
- prereqs: konto członka z treścią osobistą sprzed dołączenia
- source: #1711 (ADR-0019, design `docs/plans/1711-personal-scope-design.md`)

## Scenariusz (odtworzenie zgłoszenia #1711)

1. Zarejestruj się jako student bez organizacji.
2. Utwórz bank pytań i jedno pytanie w tym banku.
3. Przyjmij zaproszenie menedżera do organizacji.
4. Otwórz „Moje pytania” w zakresie organizacji — banku nie ma (`0 banków`).
5. Otwórz przełącznik organizacji i wybierz „Osobiste”.
6. Otwórz „Moje pytania” — bank jest na liście; otwórz go, pytanie się ładuje.
7. Wróć do organizacji przez przełącznik — bank znowu znika.

## Expected result

- Krok 5 przenosi do zakresu osobistego; nagłówek przełącznika pokazuje
  „StudiQ” i „Osobiste” (znak StudiQ, nazwa i zakres), a nie nazwę organizacji.
- Nagłówek menu to „Przestrzenie”. Pozycja „Osobiste” jest pierwsza na liście, ma
  dwie linie — „StudiQ” i „Osobiste” — i znacznik bieżącego zakresu; jeden dzielnik
  stoi dopiero przed „Dołącz do klasy”.
- Krok 6 pokazuje bank utworzony przed dołączeniem i jego pytanie.
- Krok 7 pokazuje listę organizacji bez tego banku.
- Konto menedżera nie ma pozycji „Osobiste” w przełączniku.
- „Dołącz do klasy” jest widoczne w menu i otwiera ekran dołączania jednym
  kliknięciem w obu zakresach.

## Suite seed — tenant model (reconciled)

The legacy repro creates content before the join. The suite tenant is already an
organization member, so the spec creates the pre-join bank through the real API
while the session is in the personal scope — the row is a NULL-org row, exactly
as a bank created before the join is. It then switches back to the org before the
first UI assertion.

- Case tenant: `tenantKey('qa/cases/ONB-11.md', 'ONB-11', 'qa-shared')` →
  `ONB-11.md::ONB-11::qa-shared`
- Seed: `bun scripts/qa-tenant.ts ONB-11 --profile content --fresh` — an
  organization with a manager, a teacher and a student member, plus the default
  group. No bank is seeded; the case owns the personal bank it creates.
- Spec: `__tests__/qa/ONB/ONB-11.spec.ts`, project
  `__tests__/qa/playwright.qa.config.ts`.
- Isolation: the bank name carries a timestamp and the personal scope keeps the
  row out of the org list. Cleanup is unnecessary: the tenant is per case and a
  re-run uses a new name.
- Locales: the full flow runs once with `NEXT_LOCALE=pl` and once with
  `NEXT_LOCALE=en`. A third test asserts the manager gets no Personal item.
