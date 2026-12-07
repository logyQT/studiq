# MGR-SEAT-04 — Zmiana liczby płatnych miejsc w obu kierunkach

- id: MGR-SEAT-04
- priority: P2 ważny
- module: MGR – Panel managera organizacji (/manage)
- section: Licencje / miejsca (/manage/seats)
- prereqs: MGR-SEAT-02
- source: #1511 PR4

## Intent

Pula miejsc jest licencją kupioną na daną liczbę miejsc. Model jest jak w Microsoft 365:
**dodanie miejsc płaci się od razu**, a **zmniejszenie** obowiązuje dopiero przy odnowieniu —
bez zwrotu i bez uznania na następnej fakturze. Ten przypadek sprawdza oba kierunki z karty
kupionej licencji: podpowiedź right-size, podgląd kwoty, potwierdzenie, płatność w Checkout
(dodanie) i trwały zapis.

Sterowanie prawdziwą liczbą miejsc należy do `org.billing.manage`; `org.seat.manage` czyta pule
i przydziela miejsca, ale nie zmienia liczby płatnych miejsc.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/MGR-SEAT-04.md', 'MGR-SEAT-04 right-sizing a paid seat count', 'qa-shared')`
  plus a per-run suffix (`QA_RUN_SUFFIX`, otherwise fresh). Every org/user/role id is
  `tenantId(key, entity)`; the e-mails are `qa+<shorthash>+<role>@test.local`.
- **Profile**: `__tests__/qa/profiles/MGR-SEAT-04.json` declares
  `{"profile": "content", "plan": "hub", "personalPlan": "plus"}` and a roster:
  - `manager` — manager account, `admin` org role (holds `org.billing.manage` and `org.seat.manage`);
  - `student` — student account, `member` org role — the seated member.
- **Pools**: the spec provisions one pool, `ai_pro` × 3, through
  `POST /api/v1/organization/seats/pools` and clears this tenant's assignment rows first, so a
  re-run starts from „pools nobody holds”. Nothing global is written.
- **Driver**: mock. Zasymulowany dostawca nie ma granicy odnowienia, więc zmniejszenie w tym
  przebiegu działa od razu i okno mówi to wprost; Stripe planuje je na koniec okresu i wtedy
  okno podaje datę odnowienia (pokrywa to test jednostkowy okna i test integracyjny).
  Zwiększenie przechodzi przez formularz mock Checkout.
- **Stan zaplanowanego zmniejszenia** (`pendingQuantity`) jest tylko w Stripe: mock zapisuje
  zmniejszenie od razu, więc żadna pula w tym przebiegu nie ma zaplanowanej redukcji i ten
  przypadek nie sprawdza jej banera ani podpowiedzi w tabeli. Ten baner nazywa licencję i obie
  liczby („{plan}: liczba płatnych miejsc spadnie z 3 do 1 od {data}.”), a podpowiedź przy
  liczbie wykupionych miejsc brzmi „→ 1 · {data}”; utrwala je test renderowania
  `__tests__/unit/app/seat-pools-pending-reduction.test.ts`.

## Steps

1. Wykonaj `POST /api/v1/organization/seats/pools` `{"planKey":"ai_pro","quantity":3}`.
2. Przydziel miejsce członkowi `student` przez `POST /api/v1/organization/seats/assignments`.
3. Odczytaj `GET /api/v1/organization/seats/pools` i sprawdź pola puli: `quantity` = 3,
   `assigned` = 1, `rightSizeTarget` = 1, `overAssigned` = false.
4. Otwórz `/manage/seats`. Nad kartą „Pule miejsc” jest podpowiedź
   „Płacisz za 3 miejsca, a przydzielono 1. Dostosuj do 1.” z akcją „Dostosuj do 1”.
5. Kliknij „Dostosuj do 1”. Okno „Zmień liczbę płatnych miejsc” pokazuje
   „Płatne miejsca teraz” = 3, „Nowa liczba płatnych miejsc” = 1, „Brak opłaty dziś” oraz
   zdanie „Zmniejszenie obowiązuje od razu. Nie pobieramy dziś opłaty.”.
6. Potwierdź „Zaplanuj zmniejszenie”.
7. Ustaw liczbę miejsc na 2 w karcie licencji i kliknij „Zmień liczbę miejsc”.
8. Potwierdź „Zapłać i dodaj miejsca”, zapłać w formularzu Checkout (karta testowa) i wróć
   na `/manage/seats`.
9. Wyloguj się i zaloguj jako `student`, żeby sprawdzić plan i limit.

## Expected result

- Krok 3: pula ma 3 płatne miejsca, 1 przydzielone, a `rightSizeTarget` = 1 — cel liczy serwer,
  więc strona i API nie mogą się różnić.
- Krok 4: podpowiedź jest na poziomie strony (nad kartą „Pule miejsc”), nie w tabeli pul; tabela
  nie dostaje żadnego sterowania.
- Krok 5: podgląd nic nie zmienia; **nie ma uznania ani zwrotu** — zmniejszenie jest bezpłatne.
  W trybie mock okno mówi, że zmniejszenie obowiązuje od razu, bo symulowany dostawca nie ma
  granicy odnowienia. W Stripe to samo okno odkłada zmniejszenie do odnowienia i podaje datę
  („Zachowujesz te miejsca do {data}.”); tę gałąź utrwala test jednostkowy okna
  `__tests__/unit/app/plan-change-dialog.test.ts`.
- Krok 6: toast „Liczba płatnych miejsc została zmieniona.”, podpowiedź znika, a karta licencji
  pokazuje 1 płatne miejsce. `GET /api/v1/organization/seats/pools` zwraca `total` = 1,
  `assigned` = 1, `rightSizeTarget` = null. W trybie mock zmniejszenie zapisuje się od razu;
  w Stripe `total` zostaje na 3 do odnowienia i pojawia się `pendingQuantity` = 1.
- Krok 7–8: okno pokazuje kwotę do zapłaty dziś (1 × 39,99 zł). W trybie mock jest to
  pełna miesięczna cena za każde dodane miejsce — symulacja nie proporcjonuje kwoty;
  Stripe wycenia proporcjonalną różnicę. Po potwierdzeniu otwiera się
  Checkout, a liczba płatnych miejsc zmienia się **dopiero po płatności** — po powrocie
  `GET /api/v1/organization/seats/pools` zwraca `total` = 2.
- Krok 9: przydzielony członek nadal ma `ai.chat`, a `/me/plan` zwraca `ai_pro` z
  `max_ai_tokens_per_month` = 9 000 000 — zmiana liczby płatnych miejsc nie odbiera
  przydzielonego miejsca.

## Out of scope

- Prawdziwy harmonogram Stripe (zmniejszenie przy odnowieniu) i zwrot płatności przy błędzie
  zapisu — pokrywają testy integracyjne `ai-seat-right-size` i jednostkowe uzupełnienia płatności.
- Stan `overAssigned` (dostawca rozlicza mniej miejsc, niż przydzielono): produkt go nie
  tworzy, więc QA go nie wymusza; blokadę pokrywa test integracyjny `ai-seat-over-assigned`.
- Zakup nowej puli (MGR-SEAT-01) i zwolnienie miejsca (MGR-SEAT-03).
