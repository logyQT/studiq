# BIL-10 — Zmiana planu organizacji w dół (Hub → Team)

- id: BIL-10
- priority: P2 ważny
- module: BIL – Plany, rozliczenia i płatność (symulowana)
- section: Zmiana planu (/manage/billing)
- prereqs: BIL-04
- source: #1610

## Intent

Obniżenie planu organizacji nic nie pobiera: prawdziwy dostawca zachowuje Hub do
końca okresu, a symulacja stosuje Team od razu. Ten przypadek sprawdza kopię
okna w trybie mock, brak formularza Checkout i brak nowego wiersza płatności oraz
to, że plan osobisty managera się nie zmienia.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/BIL-10.md', 'BIL-10 downgrading an organization plan', 'qa-shared')`
  plus a per-run suffix (`--fresh`).
- **Profil**: `__tests__/qa/profiles/BIL-10.json` —
  `{"profile": "content", "plan": "hub"}`. Organizacja startuje na `hub`,
  manager ma rolę `admin`.
- **Driver**: mock. Zmniejszenie obowiązuje od razu; Stripe zaplanowałby je na
  `current_period_end` i okno podałoby datę.
- **Zapis**: wyłącznie `organizations.plan` tej organizacji; żadnego wiersza
  `payments`.

## Steps

1. Zaloguj się jako `manager` i wejdź na `/manage/billing`.
2. Kliknij „StudiQ Team · 99,00 zł” w sekcji „Zmiana planu”.
3. Sprawdź okno: „Obecny plan” = StudiQ Hub, „Nowy plan” = StudiQ Team,
   „Brak opłaty dziś”, zdanie „Plan zmienia się od razu. To symulacja płatności.”
   i przycisk „Potwierdź zmianę”. Nie ma zdania „Zachowujesz plan … do …”.
4. Potwierdź i sprawdź, że nie otwiera się `/checkout`.
5. Odczytaj `GET /api/v1/organization/<id>`, `GET /api/v1/me/plan` i
   `GET /api/v1/me/payments`.
6. Odczytaj `GET /api/v1/me/personal-plan`.

## Expected result

- Krok 3: okno pokazuje zero opłaty i symulację; żadnej daty odnowienia.
- Krok 4: komunikat „Plan został zmieniony.”, okno znika, brak Checkout.
- Krok 5: organizacja ma `team`, `/me/plan` zwraca `team`, a liczba wierszy
  `payments` się nie zmienia.
- Krok 6: manager nadal nie ma planu osobistego (`404`).

## Out of scope

- Zaplanowane obniżenie w Stripe na `current_period_end` i podgląd z datą — testy
  jednostkowe `plan-change-dialog` i integracyjne plan change.
- Zwroty i uznania — produkt ich nie ma (#1610).
