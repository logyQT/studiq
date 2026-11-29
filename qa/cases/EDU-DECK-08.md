# EDU-DECK-08 — Filtr, który ukrywa wszystkie fiszki, mówi o filtrze, nie o pustej talii

- id: EDU-DECK-08
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Talie i fiszki nauczyciela
- prereqs: none
- source: issue #957 (decyzja operatora 2026-11-29)

## Steps

1. Nauczyciel tworzy osobistą talię i dodaje do niej jedną fiszkę. Otwiera talię
   (`/edu/flashcards/<deckId>`).
2. W polu „Szukaj fiszek…” wpisuje frazę, której nie zawiera żadna fiszka talii
   (np. `zz`).
3. Klika „Wyczyść filtry”.
4. W filtrze tematu wybiera temat, do którego nie należy żadna fiszka talii.
5. Otwiera inną, pustą talię (bez fiszek).

## Expected result

- Krok 2 (asercja rozstrzygająca): lista jest pusta, a zamiast „Nic tutaj jeszcze
  nie ma, stwórz swoją pierwszą fiszkę!” pojawia się „Nie znaleziono fiszek dla
  „zz”” z przyciskiem „Wyczyść filtry”. Plakietka talii nadal pokazuje „1 fiszka”.
  Ten krok zawodzi, gdy widok talii podaje siatce samo „lista jest pusta” i nie
  zna wyszukiwania.
- Krok 3: fiszka wraca na listę, a komunikat o filtrach znika.
- Krok 4 (asercja rozstrzygająca): przy braku trafień w filtrze tematu widnieje
  „Nie znaleziono fiszek dla wybranych filtrów” z „Wyczyść filtry”. Reset czyści
  także filtr tematu: lista wraca do „Wszystkie tematy” i pokazuje fiszkę.
- Krok 5 (kontrola): pusta talia zachowuje kopię zbioru — „Nic tutaj jeszcze nie
  ma, stwórz swoją pierwszą fiszkę!” i „Utwórz Swoją Pierwszą Fiszkę”, bez
  „Wyczyść filtry”.

## Seed (model tenanta)

Profil `{ "profile": "content" }`: jedna organizacja, manager, nauczyciel i
student oraz domyślna grupa `G1`. Konto nauczyciela jest właścicielem organizacji,
więc widzi `/edu`.

Spec tworzy w czasie działania, przez API produktu i tylko w tym tenancie:

- osobistą talię nauczyciela (`visibility: 'personal'`) z jedną fiszką;
- temat przez `POST /api/v1/topics` — użyty w kroku 4, nieprzypisany do fiszki;
- drugą, pustą osobistą talię do kroku 5.

Nic globalnego nie jest zapisywane: żadne ustawienie administracyjne, flaga
funkcji, plan, statystyka platformy ani wiersz singletonu.
