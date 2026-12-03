# MGR-AI-01 — Dzienny limit AI należy do licencji, nie do członka

- id: MGR-AI-01
- priority: P1 krytyczny
- module: MGR – Panel managera organizacji (/manage)
- section: Licencje / miejsca (/manage/seats)
- prereqs: MGR-SEAT-02
- source: #1511 PR6 / #1650

## Intent

Pula miejsc jest licencją, którą organizacja płaci. Od #1650 dzienny limit tokenów AI należy do
**licencji** (wiersza puli), a nie do członka: pula o `N` miejscach ma `N × kwota planu` tokenów na
dzień UTC. Bez tego ograniczenia manager mógł obrócić członkami na jednym płatnym miejscu i dać
każdemu pełną kwotę: jedno miejsce Lite (100 000 tokenów) obsłużyłoby `liczba członków × 100 000`
tokenów dziennie.

Ten przypadek utrwala właśnie rotację: członek A wyczerpuje licencję, manager zwalnia jego miejsce
i przydziela je członkowi B, a B dostaje odmowę **przed** strumieniem — mimo że jego własny licznik
jest pusty. Odmowa nie zapisuje niczego.

## Seed (QA-suite tenant)

- **Tenant key**: `tenantKey('qa/cases/MGR-AI-01.md', 'MGR-AI-01 licence daily AI bound', 'qa-shared')`
  plus a per-run suffix (`QA_RUN_SUFFIX`, otherwise fresh). Every org/user/role id is
  `tenantId(key, entity)`; the e-mails are `qa+<shorthash>+<role>@test.local`.
- **Profile**: `__tests__/qa/profiles/MGR-AI-01.json` declares the `content` profile on the `hub` plan
  with a roster:
  - `manager` — manager account, `admin` org role (holds `org.billing.manage` and `org.seat.manage`);
  - `studentA` — student account, `member` org role — the member who spends the licence day;
  - `studentB` — student account, `member` org role — the member the seat rotates to;
  - both students stay on the `free` personal plan, so the only AI quota in play is the licence's.
- **Pools**: the spec buys one `ai_lite` pool × 1 through `POST /api/v1/organization/seats/pools`
  (mock driver) and asserts `assigned` = 0. A fresh tenant has no pool; nothing global is written.
- **Zużycie**: the spec writes the day's 100 000 tokens with
  `reserve_ai_tokens(actor, org, 60 000, 40 000, 100 000)` on the service client, with `studentA`
  as the explicit actor — the same call the chat route makes after a stream. `service_role` ma na
  tabeli `seat_pool_daily_activity` tylko `select`; the ledger writer is the definer function, and
  a signed-in member cannot execute it (#1712 F2).
- **Driver**: mock; żaden model nie jest wołany — ten przypadek sprawdza bramkę, nie odpowiedź AI.

## Steps

1. Zaloguj się jako `manager`. Wykonaj `POST /api/v1/organization/seats/pools`
   `{"planKey":"ai_lite","quantity":1}`. Sprawdź, że odpowiedź ma `assigned` = 0 i `total` = 1,
   a potem odczytaj `GET /api/v1/organization/seats/pools` i sprawdź, że pula ma
   `tokensToday` = 0 i `dailyAllowance` = 100 000.
2. Przydziel miejsce członkowi `studentA` przez `POST /api/v1/organization/seats/assignments`.
3. Klientem usługowym wywołaj `reserve_ai_tokens` z `studentA` jako aktorem, id organizacji,
   60 000 tokenów wejścia, 40 000 wyjścia i limitem 100 000; dzień UTC funkcja wylicza sama.
   Odpowiedź musi mieć `accepted` = true, `input_total` = 60 000, `output_total` = 40 000.
4. Odczytaj `GET /api/v1/organization/seats/pools`. Pula ma `tokensToday` = 100 000 i
   `dailyAllowance` = 100 000.
5. Zwolnij miejsce `studentA` (`DELETE /api/v1/organization/seats/assignments/{id}`) i przydziel to
   samo miejsce członkowi `studentB` (`POST /api/v1/organization/seats/assignments`).
6. W sesji `studentB` odczytaj `GET /api/v1/ai/usage`. Odpowiedź ma `current` = 0, `limit` = 100 000,
   `pool.used` = 100 000 i `pool.dailyLimit` = 100 000.
7. W tej samej sesji wyślij `POST /api/v1/ai/chat` z poprawnym ciałem wiadomości.
8. Odczytaj ponownie `GET /api/v1/ai/usage` w sesji `studentB`, a potem
   `GET /api/v1/organization/seats/pools` jako `manager`.
9. Zaloguj się jako `manager` i otwórz `/manage/seats`. Karta licencji „StudiQ AI Lite” pokazuje
   wiersz „AI dziś (pula)” z wartością `100 000 / 100 000`.

## Expected result

- Krok 1: nowa pula licencji nie ma przydzielonych miejsc, a jej licznik dnia jest pusty. Limit dnia
  to jedno miejsce × kwota Lite (100 000), bo plan `hub` nie niesie własnej kwoty AI.
- Krok 2: przydział zajmuje jedyne miejsce puli i zwraca `201`.
- Krok 3: funkcja zapisuje wiersz członka i wiersz puli w jednym wywołaniu. Kwota puli jest
  ograniczona do jednej kwoty planu na członka na dzień, więc całe 100 000 trafia do licencji.
- Krok 4: licznik licencji to suma obu liczników, nie licznik członka; limit dnia to
  `1 × 100 000`.
- Krok 6: nowy członek ma pusty własny licznik i pełny limit planu (`current` = 0,
  `limit` = 100 000), ale pula jest już wyczerpana — `pool.used` = `pool.dailyLimit` = 100 000.
- Krok 7: odpowiedź to **429** z nagłówkiem `x-error-code: USAGE_LIMIT_EXCEEDED` i ciałem
  `{"success":false,"error":"USAGE_LIMIT_EXCEEDED"}`. Bramka działa przed strumieniem, więc nie ma
  ani odpowiedzi modelu, ani zapisu.
- Krok 8: `current` członka B nadal wynosi 0, a licznik puli nadal 100 000 — odmowa nic nie zapisała.
- Krok 9: strona pokazuje zużycie licencji w polskim formacie liczb (`100 000`, nie `100000`)
  przy etykiecie „AI dziś (pula)”.

## Out of scope

- Dokładna granica przed strumieniem: bramka czyta licznik przed strumieniem, więc `N` skoordynowanych
  strumieni świeżych członków może dojść do około `2N × kwota` w jednym dniu. Rezerwacja przed
  strumieniem jest osobnym zadaniem (#1712).
- Prawdziwy Stripe: przebieg działa na driverze mock, więc pula nie ma wiersza rozliczeniowego i
  `quantity` równa się `total`. Filtr trybu rozliczeń w `seat_pool_token_usage` pokrywa test
  integracyjny `ai-seat-licence`.
- Zakup miejsc (MGR-SEAT-01), samo przydzielenie miejsca (MGR-SEAT-02) i zwolnienie (MGR-SEAT-03).
- Odpowiedź modelu i jakość treści: żaden model nie jest wołany.
