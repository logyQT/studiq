# BIL-08 — Zmiana planu indywidualnego w dół (Pro → Plus)

- id: BIL-08
- priority: P2 ważny
- module: BIL – Plany, rozliczenia i płatność (symulowana)
- section: Zmiana planu (/app/billing)
- prereqs: BIL-01
- source: #1610

## Intent

Obniżenie planu nic nie pobiera: prawdziwy dostawca zachowuje wyższy plan do końca
okresu, a symulacja nie ma granicy odnowienia i stosuje niższy plan od razu. Ten
przypadek sprawdza kopię okna w trybie mock („obowiązuje od razu”, etykieta
symulacji), brak formularza Checkout, brak nowego wiersza płatności i to, że
warstwa organizacji się nie zmienia.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/BIL-08.md', 'BIL-08 downgrading an individual plan', 'qa-shared')`
  plus a per-run suffix (`--fresh`).
- **Profil**: `__tests__/qa/profiles/BIL-08.json` —
  `{"profile": "content", "personalPlan": "pro"}`. Student pod testem ma plan
  osobisty `pro`; organizacja (domyślnie `launch`) daje drugą warstwę.
- **Driver**: mock. Zmniejszenie obowiązuje od razu; Stripe zaplanowałby je na
  `current_period_end` i okno podałoby datę (pokrywa to test jednostkowy okna).
- **Zapis**: wyłącznie `profiles.personal_plan_key` studenta; żadnego wiersza
  `payments`.

## Steps

1. Zaloguj się jako `student` i wejdź na `/app/billing`.
2. Kliknij „StudiQ Plus · 19,99 zł” w sekcji „Zmiana planu”.
3. Sprawdź okno: „Obecny plan” = StudiQ Pro, „Nowy plan” = StudiQ Plus,
   „Brak opłaty dziś”, zdanie „Plan zmienia się od razu. To symulacja płatności.”
   i przycisk „Potwierdź zmianę”. Nie ma zdania „Zachowujesz plan … do …”.
4. Potwierdź i sprawdź, że nie otwiera się `/checkout`.
5. Odczytaj `GET /api/v1/me/personal-plan` i `GET /api/v1/me/payments`.
6. Wyloguj się i zaloguj jako `manager`; odczytaj
   `GET /api/v1/organization/<id>` i `GET /api/v1/me/personal-plan`.

## Expected result

- Krok 3: okno pokazuje zero opłaty i symulację; żadnej daty odnowienia, bo
  symulowany dostawca jej nie ma.
- Krok 4: komunikat „Plan został zmieniony.”, okno znika, adres nie prowadzi do
  Checkout.
- Krok 5: `/me/personal-plan` zwraca `plus`, a liczba wierszy `payments` się nie
  zmienia — obniżenie nie jest zakupem.
- Krok 6: organizacja nadal ma `launch`, a manager nadal nie ma planu osobistego
  (`404`).

## Out of scope

- Zaplanowane obniżenie w Stripe na `current_period_end` i jego podgląd z datą —
  testy jednostkowe `plan-change-dialog` i integracyjne plan change.
- Zwroty i uznania — produkt ich nie ma (#1610).
