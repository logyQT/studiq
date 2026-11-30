# BIL-07 — Zmiana planu indywidualnego w górę (Plus → Pro)

- id: BIL-07
- priority: P1 krytyczny
- module: BIL – Plany, rozliczenia i płatność (symulowana)
- section: Zmiana planu (/app/billing)
- prereqs: BIL-01
- source: #1610

## Intent

Podniesienie planu indywidualnego płaci **różnicę za pozostały okres** w Checkout,
a plan zmienia się dopiero po tej płatności (#1610). Ten przypadek sprawdza całą
ścieżkę na planie osobistym: podgląd kwoty, formularz Checkout, zapis planu i to,
że warstwa organizacji się nie zmienia.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/BIL-07.md', 'BIL-07 upgrading an individual plan', 'qa-shared')`
  plus a per-run suffix (`--fresh`).
- **Profil**: `__tests__/qa/profiles/BIL-07.json` —
  `{"profile": "content", "personalPlan": "plus"}`. Student pod testem ma plan
  osobisty `plus`, a organizacja (domyślnie `launch`) daje drugą warstwę, której
  zmiana nie może ruszyć. Manager ma rolę organizacyjną `admin`.
- **Driver**: mock. Symulacja wycenia różnicę z katalogu (`3999 − 1999 = 2000`
  groszy) i nie proporcjonuje kwoty za dni.
- **Zapis**: wyłącznie `profiles.personal_plan_key` studenta plus jeden wiersz
  `payments` (2000 groszy). Katalog planów jest tylko czytany.

## Steps

1. Zaloguj się jako `student` i wejdź na `/app/billing`.
2. Kliknij „StudiQ Pro · 39,99 zł” w sekcji „Zmiana planu”.
3. Sprawdź okno: „Obecny plan” = StudiQ Plus, „Nowy plan” = StudiQ Pro,
   „Do zapłaty dziś” = 20,00 zł, zdanie o opłaconym pozostałym okresie i przycisk
   „Zapłać i zmień plan”.
4. Potwierdź. Na `/checkout` sprawdź podsumowanie „StudiQ Plus → StudiQ Pro”,
   20,00 zł i ostrzeżenie o symulacji.
5. Zapłać kartą 4242 4242 4242 4242, 12/30, CVC 123.
6. Po powrocie na panel odczytaj `GET /api/v1/me/personal-plan` i
   `GET /api/v1/me/payments`.
7. Wyloguj się i zaloguj jako `manager`; odczytaj
   `GET /api/v1/organization/<id>` i `GET /api/v1/me/personal-plan`.

## Expected result

- Krok 3: okno nie zmienia planu (podgląd nic nie zapisuje). Kwota to różnica
  katalogowa, nie pełna cena Pro.
- Krok 4: adres to `/checkout?kind=plan_change&plan_id=pro&from=plus&amount=2000`.
  Formularz pokazuje oba plany i różnicę; „Zapłać 20,00 zł” jest aktywne po
  wypełnieniu pól.
- Krok 5–6: komunikat „Płatność udana! Przekierowywanie…”, strona „Zakup udany!”,
  potem panel studenta. `/me/personal-plan` zwraca `pro`, a `payments` ma jeden
  nowy wiersz: `planKey` = `pro`, `amount` = 2000, `currency` = `PLN`.
- Krok 7: organizacja nadal ma `launch`, a manager nadal nie ma planu osobistego
  (`404`) — zmiana osobista nie rusza warstwy organizacji.

## Out of scope

- Prawdziwe proporcjonowanie Stripe za pozostałe dni i faktura w Checkout —
  pokrywają testy jednostkowe `billing.preview-change` i integracyjne plan change.
- Ponowne użycie sesji Checkout i odzyskiwanie po błędzie zapisu — testy
  integracyjne płatności.
