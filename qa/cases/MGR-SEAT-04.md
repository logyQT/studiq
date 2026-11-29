# MGR-SEAT-04 — Dostosowanie liczby płatnych miejsc

- id: MGR-SEAT-04
- priority: P2 ważny
- module: MGR – Panel managera organizacji (/manage)
- section: Licencje / miejsca (/manage/seats)
- prereqs: MGR-SEAT-01, MGR-SEAT-02
- source: #1511 PR4

## Intent

Pula miejsc jest licencją kupioną na daną liczbę miejsc. Gdy przydzielono mniej miejsc niż
się płaci, organizacja płaci za puste miejsce. Ten przypadek sprawdza **zmianę liczby płatnych
miejsc** (right-size) z karty kupionej licencji: podpowiedź na stronie, podgląd kwoty (uznanie
przy zmniejszeniu), potwierdzenie i trwały zapis.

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

## Steps

1. Wykonaj `POST /api/v1/organization/seats/pools` `{"planKey":"ai_pro","quantity":3}`.
2. Przydziel miejsce członkowi `student` przez `POST /api/v1/organization/seats/assignments`.
3. Odczytaj `GET /api/v1/organization/seats/pools` i sprawdź pola puli: `quantity` = 3,
   `assigned` = 1, `rightSizeTarget` = 1, `overAssigned` = false.
4. Otwórz `/manage/seats`. Nad kartą „Pule miejsc” jest podpowiedź
   „Płacisz za 3 miejsca, a przydzielono 1. Dostosuj do 1.” z akcją „Dostosuj do 1”.
5. Kliknij „Dostosuj do 1”. Okno „Zmień liczbę płatnych miejsc” pokazuje
   „Płatne miejsca teraz” = 3, „Nowa liczba płatnych miejsc” = 1 oraz wiersz
   „Uznanie na następnej fakturze” = „79,98 zł” (2 × 39,99).
6. Potwierdź „Potwierdź zmianę”.
7. Odczytaj pulę ponownie i zaloguj się jako `student`, żeby sprawdzić plan i limit.

## Expected result

- Krok 3: pula ma 3 płatne miejsca, 1 przydzielone, a `rightSizeTarget` = 1 — cel liczy serwer,
  więc strona i API nie mogą się różnić.
- Krok 4: podpowiedź jest na poziomie strony (nad kartą „Pule miejsc”), nie w tabeli pul; tabela
  nie dostaje żadnego sterowania.
- Krok 5: podgląd nic nie zmienia; kwota ujemna jest pokazana jako **uznanie na następnej
  fakturze**, nigdy jako ujemna opłata.
- Krok 6: toast „Liczba płatnych miejsc została zmieniona.”, podpowiedź znika, a karta licencji
  pokazuje 1 płatne miejsce. `GET /api/v1/organization/seats/pools` zwraca `total` = 1,
  `assigned` = 1, `rightSizeTarget` = null.
- Krok 7: przydzielony członek nadal ma `ai.chat`, a `/me/plan` zwraca `ai_pro` z
  `max_ai_tokens_per_day` = 300 000 — zmniejszenie liczby płatnych miejsc nie odbiera
  przydzielonego miejsca.

## Out of scope

- Zwiększenie liczby płatnych miejsc (ta sama akcja, inny kierunek) — pokrywa integracja.
- Stan `overAssigned` (dostawca rozlicza mniej miejsc, niż przydzielono): produkt go nie
  tworzy, więc QA go nie wymusza; blokadę pokrywa test integracyjny `ai-seat-over-assigned`.
- Zakup nowej puli (MGR-SEAT-01) i zwolnienie miejsca (MGR-SEAT-03).
