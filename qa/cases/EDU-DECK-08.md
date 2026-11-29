# EDU-DECK-08 — Pusta lista w widoku talii mówi o prawdziwym powodzie (filtr, brak fiszek, błąd)

- id: EDU-DECK-08
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Talie i fiszki nauczyciela
- prereqs: none
- source: issue #957 (decyzja operatora 2026-11-29), issue #1592

## Steps

1. Nauczyciel tworzy osobistą talię i dodaje do niej jedną fiszkę. Otwiera talię
   (`/edu/flashcards/<deckId>`).
2. W polu „Szukaj fiszek…” wpisuje frazę, której nie zawiera żadna fiszka talii
   (np. `zz`).
3. Klika „Wyczyść filtry”.
4. W filtrze tematu wybiera temat, do którego nie należy żadna fiszka talii.
5. Otwiera inną, pustą talię (bez fiszek).
6. Wraca do talii z kroku 1 i sprawia, że żądanie listy fiszek zawodzi (np.
   blokuje `GET /api/v1/flashcards?*` w narzędziach deweloperskich), po czym
   otwiera talię.
7. Odblokowuje żądanie i klika „Spróbuj ponownie”.
8. Powtarza krok 6 z wpisaną frazą `zz`.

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
- Krok 6 (asercja rozstrzygająca): lista mówi „Nie udało się wczytać listy” i daje
  „Spróbuj ponownie”. Nie ma ani kopii pustej talii, ani „Wyczyść filtry”, ani
  przycisku tworzenia pierwszej fiszki. Ten krok zawodzi, gdy siatka dostaje samo
  „lista jest pusta” bez informacji o błędzie.
- Krok 7: fiszka wraca na listę, a komunikat o błędzie znika — ponowienie naprawdę
  ponawia żądanie.
- Krok 8 (asercja rozstrzygająca): przy aktywnym wyszukiwaniu nieudane żądanie
  nadal mówi o błędzie, a nie „Nie znaleziono fiszek dla „zz””. Po odblokowaniu
  i „Spróbuj ponownie” lista pokazuje „Nie znaleziono fiszek dla „zz”” (żądanie
  się udało i naprawdę nie ma trafień), a „Wyczyść filtry” przywraca fiszkę.
- W interfejsie angielskim te same stany brzmią „The list could not be loaded”
  i „Try again”; kopia o pustej talii nie pojawia się także po angielsku.

## Wariant błędu (#1592)

Nieudane wczytanie listy to trzeci powód pustej siatki obok filtra i pustej talii.
Widok talii przekazuje siatce `isError` i `onRetry` z `useCursorPagination`, tak
jak robi to `collection-screen.tsx`; `PageGrid` rysuje wtedy `ErrorState` przed
oba stanami pustymi i przed szkieletem. Kopie „Nie udało się wczytać listy”
i „Spróbuj ponownie” należą do `EmptyStates` — ten ekran nie dodaje własnych.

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
