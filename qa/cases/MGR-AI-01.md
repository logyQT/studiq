# MGR-AI-01 — Okna AI (miesiąc, tydzień, 5 godzin) należą do licencji, nie do członka

- id: MGR-AI-01
- priority: P1 krytyczny
- module: MGR – Panel managera organizacji (/manage)
- section: Licencje / miejsca (/manage/seats)
- prereqs: MGR-SEAT-02
- source: #1511 PR6 / #1650 / #1721

## Intent

Pula miejsc jest licencją, którą organizacja płaci. Od #1721 budżet AI należy do
**licencji** (wiersza puli), a nie do członka: pula o `N` miejscach ma `N × miesięczna kwota
planu` tokenów na miesiąc rozliczeniowy, przyciętych dwoma oknami — 5 godzin (5% miesiąca)
i tydzień (30%). Bez tego ograniczenia manager mógł obrócić członkami na jednym płatnym
miejscu i dać każdemu pełną kwotę: jedno miejsce Lite (3 000 000 tokenów miesięcznie)
obsłużyłoby `liczba członków × 3 000 000` tokenów rozliczanego okresu, a pełne 5 godzin
licencji wyczerpałoby się w kilka minut.

Ten przypadek utrwala właśnie rotację: członek A wyczerpuje okno 5 godzin licencji, manager
zwalnia jego miejsce i przydziela je członkowi B, a B dostaje odmowę **przed** strumieniem —
mimo że jego własne okna są puste. Odmowa nie zapisuje niczego.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/MGR-AI-01.md', 'MGR-AI-01 licence monthly AI bound', 'qa-shared')`
  plus a per-run suffix (`QA_RUN_SUFFIX`, otherwise fresh). Every org/user/role id is
  `tenantId(key, entity)`; the e-mails are `qa+<shorthash>+<role>@test.local`.
- **Profile**: `__tests__/qa/profiles/MGR-AI-01.json` declares the `content` profile on the `hub` plan
  with a roster:
  - `manager` — manager account, `admin` org role (holds `org.billing.manage` and `org.seat.manage`);
  - `studentA` — student account, `member` org role — the member who spends the licence's
    5-hour window;
  - `studentB` — student account, `member` org role — the member the seat rotates to;
  - both students stay on the `free` personal plan, so the only AI quota in play is the licence's.
- **Pools**: the spec buys one `ai_lite` pool × 1 through `POST /api/v1/organization/seats/pools`
  (mock driver) and asserts `assigned` = 0. A fresh tenant has no pool; nothing global is written.
- **Zużycie**: the spec spends the licence's 5-hour window with `reserve_ai_budget` and
  `settle_ai_budget` on the service client, with `studentA` as the explicit actor and
  `p_limit = 3 000 000` — the same calls the chat route makes before and after a stream. The
  hold is settled for the amount it reserved, so five holds charge the window to
  `150 000 / 150 000`. `service_role` can execute the budget RPCs and read the window tables,
  but cannot write them; a signed-in member can execute neither (#1712 F2, #1721).
- **Driver**: mock; żaden model nie jest wywołany — ten przypadek sprawdza bramkę, nie odpowiedź AI.

## Steps

1. Zaloguj się jako `manager`. Wykonaj `POST /api/v1/organization/seats/pools`
   `{"planKey":"ai_lite","quantity":1}`. Sprawdź, że odpowiedź ma `assigned` = 0, `total` = 1
   i `quantity` = 1, a potem odczytaj `GET /api/v1/organization/seats/pools` i sprawdź, że pula
   ma `windows.month.used` = 0, `windows.month.limit` = 3 000 000, `windows.session.used` = 0
   i `windows.session.limit` = 150 000.
2. Przydziel miejsce członkowi `studentA` przez `POST /api/v1/organization/seats/assignments`.
3. Klientem usługowym wywołuj `reserve_ai_budget(studentA, org, false, 3 000 000, 8 192)`
   i `settle_ai_budget(actor, reservation_id, reserved, 0)` do chwili, gdy rezerwacja zwróci
   zero wierszy. To wyczerpuje okno 5 godzin puli: pięć rezerwacji, cztery po 32 768
   tokenów i piąta przycięta do 18 928, daje razem `150 000 / 150 000`.
4. Odczytaj `GET /api/v1/organization/seats/pools`. Pula ma `windows.session.used` = 150 000
   i `windows.session.limit` = 150 000; `binding` = `session`. Wiersz miesiąca nadal pokazuje
   `150 000 / 3 000 000`.
5. Zwolnij miejsce `studentA` (`DELETE /api/v1/organization/seats/assignments/{id}`) i przydziel to
   samo miejsce członkowi `studentB` (`POST /api/v1/organization/seats/assignments`).
6. W sesji `studentB` odczytaj `GET /api/v1/ai/usage`. Odpowiedź ma
   `member.month.used` = 0, `member.month.limit` = 3 000 000, `pool.session.used` = 150 000
   i `pool.session.limit` = 150 000.
7. W tej samej sesji wyślij `POST /api/v1/ai/chat` z poprawnym ciałem wiadomości.
8. Odczytaj ponownie `GET /api/v1/ai/usage` w sesji `studentB`, a potem
   `GET /api/v1/organization/seats/pools` jako `manager`.
9. Zaloguj się jako `manager` i otwórz `/manage/seats`. Karta licencji „StudiQ AI Lite” pokazuje
   wiersz „AI w tym okresie rozliczeniowym (pula)” z wartością `150 000 / 3 000 000` oraz
   wiersz „AI w tym oknie 5 godzin (pula)” z wartością `150 000 / 150 000`.

## Expected result

- Krok 1: nowa pula licencji nie ma przydzielonych miejsc, a jej okna są puste. Miesięczny
  limit to jedno miejsce × kwota Lite (3 000 000), bo plan `hub` nie niesie własnej kwoty AI;
  okno 5 godzin to 5% tej kwoty (150 000).
- Krok 2: przydział zajmuje jedyne miejsce puli i zwraca `201`.
- Krok 3: rezerwacja i rozliczenie zapisują zużycie w oknach puli i w oknach członka;
  funkcja rozlicza dokładnie okna, które nazywa rezerwacja.
- Krok 4: licznik licencji to zużycie okna puli, nie licznik członka. Okno 5 godzin jest
  wyczerpane, więc to ono wiąże (`binding` = `session`), choć miesiąc ma jeszcze zapas.
- Krok 6: nowy członek ma puste własne okna i pełny limit planu
  (`member.month.used` = 0, `member.month.limit` = 3 000 000), ale okno 5 godzin puli jest
  już wyczerpane — `pool.session.used` = `pool.session.limit` = 150 000.
- Krok 7: odpowiedź to **429** z nagłówkiem `x-error-code: USAGE_LIMIT_EXCEEDED` i ciałem
  `{"success":false,"error":"USAGE_LIMIT_EXCEEDED","detail":{"scope":"pool","window":"session"}}`.
  Bramka działa przed strumieniem, więc nie ma ani odpowiedzi modelu, ani zapisu. Komunikat
  nazywa okno 5 godzin.
- Krok 8: `member.month.used` członka B nadal wynosi 0, a okno puli nadal 150 000 — odmowa
  nic nie zapisała.
- Krok 9: strona pokazuje zużycie licencji w polskim formacie liczb (`150 000`, nie `150000`)
  przy etykiecie „AI w tym okresie rozliczeniowym (pula)”, a pod nim wiersz wiążącego okna
  5 godzin.

## Out of scope

- Dokładna granica przed strumieniem: bramka czyta okna przed strumieniem, więc `N`
  skoordynowanych strumieni świeżych członków może dojść do około `2N × kwota` w jednym oknie.
  Rezerwacja przed strumieniem jest osobnym zadaniem (#1712).
- Prawdziwy Stripe: przebieg działa na driverze mock, więc pula nie ma wiersza rozliczeniowego i
  `quantity` równa się `total`. Filtr trybu rozliczeń czyta katalog planów.
- Zakup miejsc (MGR-SEAT-01), samo przydzielenie miejsca (MGR-SEAT-02) i zwolnienie (MGR-SEAT-03).
- Odpowiedź modelu i jakość treści: żaden model nie jest wywołany.
