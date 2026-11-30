# BIL-09 — Zmiana planu organizacji w górę (Team → Hub)

- id: BIL-09
- priority: P1 krytyczny
- module: BIL – Plany, rozliczenia i płatność (symulowana)
- section: Zmiana planu (/manage/billing)
- prereqs: BIL-04
- source: #1610

## Intent

Podniesienie planu organizacji płaci różnicę za pozostały okres w Checkout, a plan
organizacji zmienia się dopiero po płatności (#1610). Ten przypadek sprawdza
autoryzację `org.billing.manage`, różnicę katalogową (299 − 99 = 200 zł), zapis
planu organizacji i brak wpływu na plan osobisty managera.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/BIL-09.md', 'BIL-09 upgrading an organization plan', 'qa-shared')`
  plus a per-run suffix (`--fresh`).
- **Profil**: `__tests__/qa/profiles/BIL-09.json` —
  `{"profile": "content", "plan": "team"}`. Organizacja startuje na `team`
  (przez `change_org_plan`), manager ma rolę `admin`, czyli
  `org.billing.manage`.
- **Driver**: mock. Symulacja wycenia różnicę z katalogu
  (`29900 − 9900 = 20000` groszy) i stosuje plan po płatności.
- **Zapis**: wyłącznie `organizations.plan` tej organizacji plus jeden wiersz
  `payments` (20000 groszy). Katalog planów jest tylko czytany.

## Steps

1. Zaloguj się jako `manager` i wejdź na `/manage/billing`.
2. Kliknij „StudiQ Hub · 299,00 zł” w sekcji „Zmiana planu”.
3. Sprawdź okno: „Obecny plan” = StudiQ Team, „Nowy plan” = StudiQ Hub,
   „Do zapłaty dziś” = 200,00 zł, zdanie o opłaconym pozostałym okresie i przycisk
   „Zapłać i zmień plan”.
4. Potwierdź. Na `/checkout` sprawdź organizację docelową, podsumowanie
   „StudiQ Team → StudiQ Hub”, 200,00 zł i ostrzeżenie o symulacji.
5. Zapłać kartą 4242 4242 4242 4242, 12/30, CVC 123.
6. Po powrocie na `/manage` odczytaj `GET /api/v1/organization/<id>`,
   `GET /api/v1/me/plan` i `GET /api/v1/me/payments`.
7. Odczytaj `GET /api/v1/me/personal-plan`.

## Expected result

- Krok 3: podgląd nic nie zapisuje; kwota to różnica, nie pełna cena Hub.
- Krok 4: adres to
  `/checkout?kind=plan_change&plan_id=hub&from=team&amount=20000&org_id=<id>`.
  „Zapłać 200,00 zł” jest aktywne po wypełnieniu pól.
- Krok 5–6: komunikaty jak w BIL-04, potem panel managera. Organizacja ma `hub`,
  `/me/plan` zwraca `hub`, a `payments` ma jeden nowy wiersz: `planKey` = `hub`,
  `amount` = 20000, `currency` = `PLN`.
- Krok 7: manager nadal nie ma planu osobistego (`404`) — zmiana organizacji go
  nie tworzy.

## Out of scope

- Prawdziwe proporcjonowanie Stripe i faktura w Checkout — testy jednostkowe
  `billing.preview-change` i integracyjne plan change.
- Ponowne użycie sesji Checkout i odzyskiwanie po błędzie zapisu — testy
  integracyjne płatności.
