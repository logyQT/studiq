// ============================================================================
// KONFIGURACJA DOKUMENTU (1:1 z Raport z projektu wdrożeniowego_INF 8.docx)
// ============================================================================

// Dane osobowe pochodzą wyłącznie ze zmiennych środowiskowych (patrz render.sh).
// W repozytorium nie ma imion, nazwisk ani numerów albumu.
#let inp(k, default: "") = sys.inputs.at(k, default: default)

#let project-title = "StudiQ – inteligentna platforma e-learningowa SaaS z hybrydowym modelem dystrybuowania usług edukacyjnych"
#let city-year = "Gdańsk 2026"
#let report-date = "5 grudnia 2026 r."

#let supervisor = inp("supervisor", default: "—")
#let supervisor-title = inp("supervisorTitle", default: "—")
#let raw-members = inp("members", default: "[]")
#let members = if raw-members.trim() == "" { () } else { json(bytes(raw-members)) }
#let member-slots = 4
#let empty-member = (name: "—", index: "—", role: "—", tasks: "—")
#let missing-members = calc.max(0, member-slots - members.len())
#let member-rows = members + range(missing-members).map(_ => empty-member)
#let row(m, key) = m.at(key, default: "—")

// Ustawienia strony A4 i dokładnych marginesów z pliku .docx
#set page(
  paper: "a4",
  margin: (
    top: 35mm,
    bottom: 9.5mm,
    left: 30mm,
    right: 25mm,
  ),
  footer-descent: 3mm,
  header: context [
    #set align(center)
    #set text(font: ("Arial", "Liberation Sans"), size: 9pt)
    UNIWERSYTET WSB MERITO W GDAŃSKU \
    WYDZIAŁ INFORMATYKI I NOWYCH TECHNOLOGII
  ],
  footer: context {
    let n = counter(page).get().first()
    if n > 1 [
      #set align(right)
      #set text(font: ("Arial", "Liberation Sans"), size: 10pt, weight: "regular")
      #numbering("1", n)
    ]
  },
)

// Bazowy styl tekstu: Times New Roman 12pt, interlinia 1.5, język polski
#set text(
  font: ("Times New Roman", "Liberation Serif"),
  size: 12pt,
  lang: "pl",
  fill: black,
)

#set par(
  leading: 0.95em, // odpowiada interlinii 1.5 w MS Word dla Times New Roman
  spacing: 0.95em,
  justify: true,
)

// Styl tabel identyczny z Wordem (obramowanie 0.5pt, wyrównanie pionowe do środka)
#set table(
  stroke: 0.5pt + black,
  align: left + horizon,
  inset: (x: 5pt, y: 4pt),
)

// Pomocnicza funkcja do nagłówków punktów w Karcie Projektu i treści
#let section-item(num, title) = {
  par(justify: false)[
    #h(6.35mm)#text(weight: "bold")[#num.#h(4mm)#title]
  ]
}

#let sub-heading(title) = {
  par(justify: false)[
    #text(weight: "bold")[#title]
  ]
}

// ============================================================================
// STRONA 1: STRONA TYTUŁOWA
// ============================================================================

#align(center)[
  #v(24mm)
  #text(size: 18pt, weight: "bold")[#project-title]

  #v(24mm)
  #text(size: 12pt, weight: "bold")[
    RAPORT Z PROJEKTU WDROŻENIOWEGO \
    kierunek Informatyka
  ]

  #v(1fr)
  #text(size: 12pt)[#city-year]
  #v(18mm)
]

#pagebreak()

// ============================================================================
// STRONA 2: KARTA PROJEKTU
// ============================================================================

#align(center)[
  #text(size: 14pt, weight: "bold")[Karta projektu]
]

#par(justify: false)[
  #text(weight: "bold")[Tytuł projektu] \
  #text(size: 14pt)[#project-title]
]

// 1. Dane Partnerów
#section-item(1, "Dane Partnerów (Beneficjent, Zleceniodawca, Potencjalny Interesariusz)")
#table(
  columns: (49.4mm, 113.1mm),
  rows: (8.1mm, 8.1mm),
  [Nazwa], [Nie dotyczy],
  [Adres], [Nie dotyczy],
)

// 2. Prowadzący przedmiot
#section-item(2, "Prowadzący przedmiot Projekt wdrożeniowy")
#table(
  columns: (49.4mm, 113.1mm),
  rows: (8.1mm, 8.1mm),
  [Imię i nazwisko], [#supervisor],
  [Stopień / Tytuł naukowy], [#supervisor-title],
)

// 3. Członkowie Zespołu projektowego (4 bloki jak w oryginale)
#section-item(3, "Członkowie Zespołu projektowego")

#let member-table(name: "—", index: "—", role: "—", tasks: "—") = block(breakable: false, {
  table(
    columns: (36.9mm, 125.6mm),
    rows: (8.1mm, 8.1mm, 8.1mm, auto),
    [Imię i nazwisko], [#name],
    [Nr albumu], [#index],
    [Rola w zespole], [#role],
    [Zadania realizowane w projekcie], [#tasks],
  )
  v(4pt)
})

#for m in member-rows {
  member-table(
    name: row(m, "name"),
    index: row(m, "index"),
    role: row(m, "role"),
    tasks: row(m, "tasks"),
  )
}

// 4–7. Pola opisowe Karty projektu
#section-item(4, "Cel projektu")
#par[
  Celem projektu jest zbudowanie inteligentnej platformy e-learningowej w modelu SaaS, która
  dopasowuje materiał do tempa i stylu nauki użytkownika oraz zdejmuje z uczelni koszty i
  bariery technologiczne wdrażania narzędzi opartych na sztucznej inteligencji.
]

#section-item(5, "Metodologia")
#par[
  Projekt prowadzono metodyką Scrum-lite: cyfrowa tablica zadań, krótkie iteracje bez
  sztywnych ram czasowych i równoległe tory pracy (organizacja i współdzielenie, sztuczna
  inteligencja, doświadczenie użytkownika). Jakość pilnują bramki CI, testy automatyczne i
  przegląd każdej zmiany.
]

#section-item(6, "Rezultat (rezultaty) projektu")
#par[
  Powstała działająca platforma obejmująca organizacje, grupy, współdzielenie zasobów,
  fiszki z algorytmem SM-2, quizy i zadania, asystenta „Agent Q”, statystyki, plany z
  limitami oraz panel administratora. System działa w środowisku stagingowym, a prace
  końcowe trwają. Szczegółowy stan opisano w rozdziale 5.
]

#section-item(7, "Termin realizacji")
#par[
  Prace trwają od lutego 2026 r. Obecny plan zakłada zamknięcie projektu w połowie grudnia
  2026 r.; do oddania raportu końcowego pozostają około dwa tygodnie.
]

#pagebreak()

// ============================================================================
// STRONA 3+: SZCZEGÓŁOWE ZAŁOŻENIA I REALIZACJA PROJEKTU
// ============================================================================

#align(center)[
  #text(size: 14pt, weight: "bold")[SZCZEGÓŁOWE ZAŁOŻENIA I REALIZACJA PROJEKTU]
]

#v(6pt)

#par(justify: false)[
  #text(style: "italic")[Raport postępu, stan na #report-date.]
]

// Sekcja 1 (w oryginale bez numeru przed "Wprowadzenie...", numeracja 1..7 zaczyna się od "Opis problemu...")
#par(justify: false)[
  #text(weight: "bold")[Wprowadzenie i cele projektu]
]
#par[
  Projekt StudiQ odpowiada na rosnące zapotrzebowanie rynku edukacyjnego na nowoczesne,
  elastyczne i spersonalizowane narzędzia wspierające proces dydaktyczny. System jest
  inteligentną platformą e-learningową działającą w modelu SaaS z hybrydowym podejściem do
  dystrybucji usług edukacyjnych. Głównym celem jest demokratyzacja i personalizacja
  edukacji wyższej oraz pozaszkolnej. Platforma integruje algorytmy sztucznej inteligencji i
  dopasowuje materiał do indywidualnego tempa oraz stylu nauki. Jednocześnie obniża bariery
  technologiczne i finansowe po stronie organizacji akademickich, które często nie mają
  budżetu ani zaplecza technicznego na samodzielne wdrażanie rozwiązań opartych na AI.
]
#par[
  Potencjalnymi beneficjentami są uczelnie wyższe, organizacje edukacyjne i firmy
  szkoleniowe oraz klienci indywidualni: studenci, uczniowie i osoby uczące się samodzielnie.
  Uczelnia otrzymuje gotową instancję z zarządzaniem członkami, rolami i grupami, a osoba
  indywidualna asystenta edukacyjnego, fiszki z powtórkami i generatory quizów. Na dzień
  #report-date platforma działa jako wdrożenie testowe (staging) i jest w ostatniej fazie
  prac przed zamknięciem projektu.
]

#section-item(1, "Opis problemu lub potrzeby")
#par[
  Tradycyjne systemy zarządzania nauczaniem oraz standardowe platformy e-learningowe
  prezentują wszystkim użytkownikom ten sam materiał w identyczny sposób. Ignorują różnice w
  tempie przyswajania wiedzy, mocnych stronach i obszarach wymagających powtórzeń. Brak
  personalizacji obniża motywację osób uczących się oraz efektywność procesu edukacyjnego.
  StudiQ zmienia ten model, wprowadzając algorytm SM-2, który na bieżąco oblicza współczynnik
  łatwości i interwały powtórek. Każdy profil ma własną tabelę konfiguracyjną, zabezpieczoną
  regułami bezpieczeństwa na poziomie wierszy, co pozwala dopasować parametry krzywej
  zapominania do wymagań ucznia.
]
#par[
  Drugim problemem jest bariera finansowa i technologiczna związana z wdrażaniem sztucznej
  inteligencji na dużą skalę. Bezpośrednia integracja z komercyjnymi interfejsami API generuje
  wysokie i trudne do przewidzenia koszty, które uderzają w rentowność platformy. Testowane
  przez zespół darmowe modele instalowane lokalnie nie radziły sobie z poprawnym
  przetwarzaniem zapytań edukacyjnych w języku polskim. Problem rozwiązano architektonicznie,
  budując własną bramkę modeli, która pozwala korzystać z optymalnych kosztowo modeli
  dostarczanych przez zewnętrznych dostawców.
]
#par[
  Trzecią barierą były sztywne struktury organizacyjne tradycyjnych systemów. Wymusiły one
  zaprojektowanie wielopoziomowego systemu kontroli dostępu, który obsługuje trzy typy kont i
  trzy role organizacyjne, a uprawnienia rozdziela na zasięgi własne, grupowe i całej
  organizacji. Dzięki temu jedna instancja obsługuje wiele grup i wydziałów bez wycieku
  danych między nimi.
]

#section-item(2, "Zakres prac")
#par[
  Zakres prac podzielono na wyspecjalizowane obszary technologiczne. Prace rozpoczęto od
  centralnego repozytorium w strukturze monorepo. Środowisko oparto na frameworku Next.js 16
  w architekturze App Router oraz środowisku uruchomieniowym Bun. Warstwa danych obejmuje
  relacyjną bazę PostgreSQL 17 z 57 tabelami i 46 funkcjami zdalnego wywołania. Kontrola
  dostępu opiera się na rolach, zasięgach uprawnień i regułach bezpieczeństwa na poziomie
  wierszy. Rdzeń edukacyjny obsługuje materiały multimedialne, fiszki, quizy, zadania,
  przedmioty i ocenianie. Znaczną część prac przeznaczono na inżynierię sztucznej
  inteligencji: wieloagentowy potok decyzyjny w architekturze ReAct, strumieniowanie
  odpowiedzi do interfejsu i zestaw narzędzi modelu. Całość uzupełnia responsywny interfejs w
  dwóch językach, polskim i angielskim.
]
#par[
  W kolejnych fazach zakres rozszerzono o współdzielenie zasobów między grupami, narzędzia
  nauczyciela, statystyki studenta, plany z limitami i rozliczaniem miejsc, płatności Stripe,
  panel administratora oraz obserwowalność (ślady, metryki, logi). Poza pierwotnym planem
  powstało środowisko stagingowe z automatycznym wdrożeniem każdej zmiany na gałęzi głównej.
]
#par[
  Zakres otwarty na dzień #report-date obejmuje: import banku pytań w jednej transakcji,
  powiązanie alertów nauczyciela z konkretnym pytaniem, bibliotekę dokumentów, listę
  kontrolną menedżera, selektor okresu dla krzywej retencji oraz linię celu na wykresie
  dziennym. Pozycje te są zaplanowane w rozdziale 7 i w bloku zadań końcowych.
]

#section-item(3, "Metodologia")
#par[
  Metodologia opiera się na lekkiej, zwinnej odmianie Scrum-lite. Jej celem jest utrzymanie
  wysokiej produktywności, elastyczności działania i ograniczenie biurokracji formalnej.
  Podstawowym narzędziem zarządzania jest cyfrowa tablica zadań, która zapewnia wizualizację
  postępów i koordynację prac na styku frontendu i backendu. Świadomym założeniem jest
  elastyczność czasowa i architektoniczna: zamiast sztywnych sprintów zespół prowadzi
  równoległe tory tematyczne. Takie podejście pozwala pracować nad niezależnymi modułami w tym
  samym czasie i ogranicza wzajemne blokowanie komponentów.
]
#par[
  Proces wytwórczy uzupełnia zasada braku warstw zgodności wstecznej. Kod, który nie spełnia
  bieżących standardów, jest usuwany i zastępowany nowym rozwiązaniem, bez sztucznego
  utrzymywania starych ścieżek. Stabilność zapewnia system bramek jakości: lint, kontrola
  typów, wykrywanie martwego kodu, kontrola duplikacji, limit rozmiaru zmiany oraz testy
  jednostkowe, integracyjne, end-to-end i scenariusze QA. Każda decyzja architektoniczna jest
  zapisana jako dokument ADR (17 decyzji), a każda zmiana przechodzi przegląd.
]

#section-item(4, "Harmonogram prac/działań")
#par[
  Proces wdrożenia zaplanowano jako ośmiofazowe przedsięwzięcie technologiczne z fazą zerową,
  rozpoczynające się w lutym 2026 r. Pierwotny plan zakładał zakończenie w drugim tygodniu
  listopada 2026 r. Obecny plan domyka projekt w połowie grudnia 2026 r., czyli około dwa
  tygodnie po dacie oddania tego raportu. Prace przebiegają równolegle na trzech torach:
  organizacja i współdzielenie, sztuczna inteligencja oraz doświadczenie użytkownika.
  Poniższa tabela pokazuje stan każdego kamienia milowego.
]

#block[
  #set text(size: 10pt)
  #table(
  columns: (13mm, 52mm, 24mm, 66mm),
  align: (left + horizon, left + horizon, left + horizon, left + horizon),
  table.header(
    [*Faza*], [*Zakres*], [*Status*], [*Postęp i uwagi*],
  ),
  [0], [Fundamenty: architektura, autoryzacja, i18n, bezpieczeństwo, obsługa błędów, moduły edukacyjne], [Zakończona], [Rdzeń działa stabilnie; brak zadań otwartych.],
  [1], [Hierarchia organizacji: grupy studyjne i uprawnienia grupowe], [Zakończona], [Grupy, członkostwo i filtry list działają.],
  [2], [Współdzielenie zasobów: widoczność prywatna i grupowa, kopiowanie, udostępnianie], [Zakończona], [Talie, tematy i banki pytań dzielone przez tabele pośrednie.],
  [3], [Narzędzia nauczyciela: kreator quizów, bank pytań, zadania, panel], [W toku], [Kreator, zadania i statystyki gotowe; otwarte: import w jednej transakcji, linki alertów, biblioteka dokumentów.],
  [4], [Integracja AI: Agent Q, narzędzia, czat, tutor], [W toku], [Narzędzia i tryby czatu gotowe; otwarte: wejście audio i obrazu.],
  [5], [Doświadczenie studenta: pulpit, powtórki SRS, statystyki], [W toku], [Pulpit, leech, fuzz i balansowanie obciążenia gotowe; otwarte: linia celu, selektor okresu.],
  [6], [Bramki dostępowe i subskrypcje: flagi, plany, limity, miejsca, Stripe], [W toku], [Implementacja ukończona; otwarte: produkcyjne klucze i webhooki Stripe.],
  [7], [Panel administratora: statystyki globalne, użytkownicy], [Zakończona], [Panel działa lokalnie; nie jest wdrażany publicznie (ADR-0009).],
  [8], [Szlify końcowe i wdrożenie: branding, SEO, onboarding, staging], [W toku], [Branding, SEO, powiadomienia i skróty gotowe; otwarte: lista kontrolna menedżera, zamknięcie QA.],
  )
]

#par[
  Analiza postępów: w połowie projektu zakończona była faza zerowa, a fazę pierwszą wskazano
  jako priorytet. Na dzień #report-date zamknięte są fazy 0, 1, 2 i 7, czyli cztery z dziewięciu
  etapów. Pozostałe fazy są zaawansowane i żadna nie jest zablokowana. Przesunięcie
  zamknięcia o około trzy tygodnie względem pierwotnego planu wynika z zakresu dodanego po
  połowie projektu: środowiska stagingowego z automatycznym wdrożeniem, rozliczania budżetu
  AI oraz rozszerzonego przebiegu QA.
]

#section-item(5, "Wyniki i osiągnięcia")
#par[
  Projekt osiągnął dojrzałość pozwalającą uruchomić pełny przebieg użytkownika na środowisku
  testowym. Poniżej opisano stan poszczególnych obszarów. Oznaczenie „w toku” wskazuje prace,
  które trwają i nie są jeszcze zamknięte.
]

#sub-heading("a) Architektura i rdzeń aplikacji")
#par[
  Zbudowano monorepo z aplikacją webową, panelem administracyjnym oraz trzema pakietami
  współdzielonymi: serwerem, biblioteką uprawnień i biblioteką komponentów. Aplikacja działa na
  Next.js 16 z App Routerem i środowiskiem Bun. Logika backendu jest podzielona na cztery
  warstwy: trasę, kontroler, model i usługę. Warstwa błędów mapuje kody domenowe na kody HTTP
  i zapisuje każde niepowodzenie w logach. Projekt zawiera ponad 150 tras API i ponad 100
  widoków.
]

#sub-heading("b) Warstwa danych")
#par[
  Baza danych liczy 57 tabel i 46 funkcji zdalnego wywołania. Schemat opisuje 222 migracje.
  Reguły bezpieczeństwa na poziomie wierszy są włączone na wszystkich tabelach publicznych, a
  funkcja audytu pozwala sprawdzić ich pokrycie. Operacje wieloetapowe, takie jak import fiszek,
  tworzenie pytania z odpowiedziami czy rozliczenie budżetu AI, wykonują się w jednej
  transakcji po stronie bazy.
]

#sub-heading("c) Bezpieczeństwo i uprawnienia")
#par[
  System obsługuje trzy typy kont (student, nauczyciel, menedżer) i trzy role organizacyjne.
  Uprawnienia mają cztery zasięgi: własny, grupowy, organizacyjny i dowolny. Każda trasa API
  jest chroniona funkcją autoryzującą, a lista tras publicznych jest jawnie zadeklarowana i
  sprawdzana testem. Działają zaproszenia z wyborem roli, podglądem i akceptacją, a usunięcie
  konta ma trzydziestodniowy okres przywracania.
]

#sub-heading("d) Organizacje i współdzielenie zasobów")
#par[
  Uczelnie dzielą się na grupy studyjne z własnymi członkami i uprawnieniami. Talie, tematy i
  banki pytań mają widoczność prywatną lub grupową i mogą być udostępniane kilku grupom
  jednocześnie. Działa kopiowanie zasobu oraz widok tylko do odczytu dla osób, które nie są
  autorami. Filtry list uwzględniają zasięg grupy, więc użytkownik widzi wyłącznie zasoby,
  do których ma prawo.
]

#sub-heading("e) Fiszki i powtórki rozłożone w czasie")
#par[
  Moduł fiszek jest zakończony. Obsługuje algorytm SM-2 z wykrywaniem kart problematycznych,
  losowym rozrzutem interwału i balansowaniem obciążenia dni powtórek. Zawiera wyszukiwanie
  pełnotekstowe, import i eksport CSV, materiały multimedialne, tryb intensywny oraz
  zawieszanie i przywracanie kart. Trwają drobne poprawki: linia celu na wykresie dziennym
  znika, gdy cel przekracza maksimum osi.
]

#sub-heading("f) Quizy, zadania i bank pytań")
#par[
  Kreator quizów obsługuje pytania jednokrotnego wyboru, prawda/fałsz i pytania otwarte.
  Zadania można publikować grupom z limitem czasu; działają ocenianie ręczne, wyniki zbiorcze,
  widok do druku i eksport odpowiedzi. Bank pytań ma akcje zbiorcze, paginację po stronie
  serwera, wyszukiwanie oraz import i eksport. W toku są: import w jednej transakcji oraz
  powiązanie alertów nauczyciela z konkretnym pytaniem.
]

#sub-heading("g) Agent Q i warstwa sztucznej inteligencji")
#par[
  Agent Q działa jako sesja czatu oparta na pętli ReAct i rejestruje dziewięć narzędzi, między
  innymi wyszukiwanie materiału, generowanie fiszek, notatek i pytań oraz ocenę odpowiedzi.
  Odpowiedzi są strumieniowane do interfejsu, a rozmowa nie jest przechowywana w bazie.
  Działają tryb tutora i polecenia ukośne: podsumowanie, wyjaśnienie i quiz. Wejście materiału
  przyjmuje pliki tekstowe do 128 KB. Bezpieczeństwo obejmuje sprawdzanie uprawnienia do
  czatu, limit 20 żądań na minutę, dzienny budżet tokenów, pule miejsc dla organizacji oraz
  blokadę adresów wewnętrznych w narzędziu pobierającym strony. Budżet wywołań zagnieżdżonych
  jest rezerwowany przed startem i rozliczany po zakończeniu. W toku: wejście audio i obrazu
  oraz stabilizacja bardzo dużych partii materiału.
]

#sub-heading("h) Statystyki i doświadczenie studenta")
#par[
  Student ma pulpit z kartami statystyk, kontynuacją nauki, kartami do powtórki i najbliższymi
  zadaniami. Statystyki pokazują aktywność dzienną, rozkład stanu kart, słabe punkty, czas
  nauki, opanowanie tematów i krzywą retencji. Nauczyciel ma statystyki klas i pytań
  problematycznych. W toku: linia celu dziennego oraz selektor okresu dla krzywej retencji.
]

#sub-heading("i) Plany, limity i płatności")
#par[
  Flaggi funkcji, plany i limity są przechowywane w bazie, więc zmiana planu nie wymaga
  wdrożenia. Działa rozliczanie miejsc w organizacji, strona cennika, ekrany rozliczeń, historia
  płatności oraz podgląd bieżącego planu. Ścieżka Stripe jest zaimplementowana; w środowisku
  testowym działa symulator płatności, a produkcja wymaga kluczy Stripe i webhooków. W toku:
  uruchomienie płatności produkcyjnych.
]

#sub-heading("j) Panel administratora")
#par[
  Osobna aplikacja administracyjna obsługuje organizacje, plany, flaggi funkcji, nadpisania
  użytkowników, zmiany ról oraz usuwanie i przywracanie kont. Panel nie jest wdrażany
  publicznie; decyzja i warunki wdrożenia są zapisane w ADR-0009.
]

#sub-heading("k) Jakość, obserwowalność i wdrożenie")
#par[
  Zestaw testów obejmuje 5 820 przypadków jednostkowych, 1 301 integracyjnych, 192 end-to-end
  i 313 scenariuszy QA. Każda zmiana przechodzi bramki CI: lint, typy, martwy kod, duplikację,
  limit rozmiaru i testy. Aplikację pokrywa stos obserwowalności: ślady, metryki i logi
  zbierane przez OpenTelemetry i prezentowane w Grafanie. Od 4 grudnia 2026 r. działa
  środowisko stagingowe z automatycznym wdrożeniem gałęzi głównej, osobną bazą Supabase,
  wyłączoną rejestracją publiczną i blokadą indeksowania. Repozytorium ma 1 403 commity i 17
  zapisanych decyzji architektonicznych.
]

#section-item(6, "Analiza ryzyka")
#par[
  W trakcie prac wystąpiły ryzyka techniczne, kosztowe i organizacyjne. Tabela zbiera te, które
  wystąpiły, wraz ze sposobem obsługi, oraz ryzyka nadal otwarte.
]

#block[
  #set text(size: 10pt)
  #table(
  columns: (42mm, 17mm, 26mm, 70mm),
  align: (left + horizon, left + horizon, left + horizon, left + horizon),
  table.header(
    [*Ryzyko*], [*Wpływ*], [*Status*], [*Działanie*],
  ),
  [Przekroczenie limitu czasu przy masowej generacji materiału], [Wysoki], [W toku], [Budżet wywołań zagnieżdżonych rezerwowany przed startem, limit kroków pętli i podział pracy na mniejsze partie.],
  [Utrata kontekstu rozmowy po przeładowaniu strony], [Średni], [W toku], [Rozmowa jest trzymana tylko w kliencie; trwa runda projektowa sesji czatu z zapisem, listą i wznawianiem rozmowy (\#1657).],
  [Koszt zapytań do komercyjnych modeli językowych], [Wysoki], [Zamknięte], [Własna bramka modeli i wybór optymalnych kosztowo dostawców; dzienny budżet tokenów i pule miejsc.],
  [Słaba jakość modeli lokalnych w języku polskim], [Wysoki], [Zamknięte], [Rezygnacja z modeli lokalnych na rzecz dostawców zewnętrznych za bramką.],
  [Reguły RLS wdrażane etapami], [Wysoki], [Zamknięte], [Reguły włączone na wszystkich tabelach publicznych, funkcja audytu pokrycia, testy uprawnień.],
  [Brak produkcyjnych płatności], [Średni], [Otwarte], [Implementacja Stripe gotowa; staging używa symulatora, produkcja wymaga kluczy i webhooków.],
  [Panel administracyjny bez wdrożenia], [Niski], [Zaakceptowane], [Panel pozostaje narzędziem wewnętrznym; warunki wdrożenia opisuje ADR-0009.],
  [Dane osobowe i sekrety w repozytorium], [Wysoki], [Zamknięte], [Schemat zmiennych bez wartości, kontrola publikowanego tekstu, dane osobowe raportu wyłącznie ze środowiska.],
  )
]

#section-item(7, "Wnioski i rekomendacje")
#par[
  Dotychczasowy przebieg prac potwierdza, że nielinearna strategia rozwoju połączona z
  wielowarstwową architekturą sprawdza się w projekcie edukacyjnym. Rdzeń systemu jest
  stabilny, a kolejne moduły dodawano bez przebudowy fundamentów. Największą wartością
  okazała się wczesna decyzja o własnej bramce modeli, która odcięła projekt od kosztów i
  ograniczeń komercyjnych interfejsów API oraz pozwoliła zachować kontrolę nad jakością
  odpowiedzi w języku polskim.
]
#par[
  Pozostałe dwa tygodnie wystarczą na domknięcie zakresu, ponieważ żadna faza nie jest
  zablokowana, a otwarte pozycje są punktowe. Priorytetem jest stabilność: zamknięcie defektów
  z pełnego przebiegu QA, powtórzenie scenariuszy end-to-end na środowisku stagingowym i
  zamrożenie kodu przed buildem końcowym. Nowe funkcje wchodzą tylko wtedy, gdy nie zagrażają
  temu terminowi.
]
#par[
  Plan na ostatnie dwa tygodnie:
]
#enum(
  numbering: "1.",
  [
    Domknięcie fazy 8: lista kontrolna menedżera, linia celu dziennego i selektor okresu dla
    krzywej retencji.
  ],
  [
    Dokończenie narzędzi nauczyciela: import banku pytań w jednej transakcji i powiązanie
    alertów z pytaniem.
  ],
  [
    Stabilizacja AI: obsługa dużych partii materiału i decyzja o wejściu audio oraz obrazu.
  ],
  [
    Pełny przebieg QA: 313 scenariuszy, testy end-to-end na stagingu, zamknięcie defektów o
    wysokim priorytecie.
  ],
  [
    Wdrożenie: zamrożenie kodu, migracje na stagingu, build końcowy i instrukcja uruchomienia.
  ],
  [
    Raport końcowy: wyniki końcowe, harmonogram zamknięcia, wnioski i aktualne zrzuty ekranu.
  ],
)
#par[
  Rekomendacja dla kolejnych etapów: po zamknięciu projektu poddać platformę ocenie władz
  uczelni i przeprowadzić zamknięte wdrożenie pilotażowe na grupie studentów i wykładowców.
  Pilotaż dostarczy danych o skuteczności algorytmu powtórek i modeli sztucznej inteligencji w
  realnym procesie dydaktycznym.
]

// ============================================================================
// BLOK ZADAŃ KOŃCOWYCH
// ============================================================================

#v(12pt)

#block(
  width: 100%,
  fill: luma(238),
  stroke: 0.5pt + luma(120),
  inset: 10pt,
  radius: 2pt,
  [
    #text(weight: "bold", size: 12pt)[TODO — ostatnie 2 tygodnie (do uzupełnienia przy oddaniu)]
    #v(4pt)
    #set par(justify: false)
    #set text(size: 11pt)
    - Wyniki końcowe modułów i zamknięcie wszystkich pozycji oznaczonych „w toku”.
    - Ostateczny harmonogram zamknięcia: daty fazy 8, zamrożenie kodu, build końcowy.
    - Końcowe wnioski i rekomendacje po pełnym przebiegu QA.
    - Aktualne zrzuty ekranu do Załączników (fiszki, quiz, Agent Q, statystyki, płatności).
    - Potwierdzenie dat dostępu w Bibliografii i weryfikacja spisu źródeł.
  ],
)

#par(justify: false)[
  #text(weight: "bold")[Bibliografia]
]
#sub-heading("Frameworki i technologie webowe")
#par(justify: false)[
  1\. Next.js Documentation. Vercel Inc. Dostęp online: https://nextjs.org/docs [dostęp: 05.12.2026]. \
  2\. React – A JavaScript library for building user interfaces. Meta Platforms, Inc. Dostęp online: https://react.dev [dostęp: 05.12.2026]. \
  3\. TypeScript – JavaScript With Syntax For Types. Microsoft Corporation. Dostęp online: https://www.typescriptlang.org/docs/ [dostęp: 05.12.2026]. \
  4\. Tailwind CSS – Rapidly build modern websites without ever leaving your HTML. Tailwind Labs Inc. Dostęp online: https://tailwindcss.com/docs/installation [dostęp: 05.12.2026]. \
  5\. shadcn/ui – Beautifully designed components built with Radix UI and Tailwind CSS. Dostęp online: https://ui.shadcn.com/docs/installation [dostęp: 05.12.2026]. \
  6\. ESLint – Pluggable JavaScript Linter. OpenJS Foundation. Dostęp online: https://eslint.org/docs/latest/ [dostęp: 05.12.2026].
]
#sub-heading("Środowiska uruchomieniowe i narzędzia deweloperskie")
#par(justify: false)[
  1\. Bun – A fast JavaScript runtime, bundler, transpiler and package manager. Jarred Sumner. Dostęp online: https://bun.sh/docs [dostęp: 05.12.2026]. \
  2\. GitHub – Software development collaboration platform. Microsoft Corporation. Dostęp online: https://docs.github.com [dostęp: 05.12.2026]. \
  3\. Vercel Documentation. Vercel Inc. Dostęp online: https://vercel.com/docs [dostęp: 05.12.2026].
]
#sub-heading("Bazy danych i przechowywanie danych")
#par(justify: false)[
  1\. PostgreSQL 17 Documentation. The PostgreSQL Global Development Group. Dostęp online: https://www.postgresql.org/docs/17/ [dostęp: 05.12.2026]. \
  2\. Supabase – The open source Firebase alternative. Supabase, Inc. Dostęp online: https://supabase.com/docs [dostęp: 05.12.2026]. \
  3\. Full-Text Search — PostgreSQL 17 Documentation. The PostgreSQL Global Development Group, rozdział 12: Full Text Search. Dostęp online: https://www.postgresql.org/docs/17/textsearch.html [dostęp: 05.12.2026]. \
  4\. Row Level Security — Supabase Documentation. Supabase, Inc. Dostęp online: https://supabase.com/docs/guides/database/postgres/row-level-security [dostęp: 05.12.2026].
]
#sub-heading("Sztuczna inteligencja i przetwarzanie języka naturalnego")
#par(justify: false)[
  1\. Function Calling – OpenAI API Documentation. OpenAI, L.P. Dostęp online: https://platform.openai.com/docs/guides/function-calling [dostęp: 05.12.2026]. \
  2\. OpenAI API Reference. OpenAI, L.P. Dostęp online: https://platform.openai.com/docs/api-reference [dostęp: 05.12.2026]. \
  3\. Yao, S., Zhao, J., Yu, D. i in. ReAct: Synergizing Reasoning and Acting in Language Models. Proceedings of the International Conference on Learning Representations (ICLR), 2023. Dostęp online: https://arxiv.org/abs/2210.03629 [dostęp: 05.12.2026]. \
  4\. Ollama – Get up and running with large language models locally. Ollama. Dostęp online: https://ollama.com/library [dostęp: 05.12.2026]. \
  5\. Server-Sent Events (SSE) – Web Living Standard. WHATWG. Dostęp online: https://html.spec.whatwg.org/multipage/server-sent-events.html [dostęp: 05.12.2026]. \
  6\. AI SDK Documentation. Vercel Inc. Dostęp online: https://ai-sdk.dev/docs [dostęp: 05.12.2026].
]
#sub-heading("Algorytm powtórek rozłożonych w czasie")
#par(justify: false)[
  1\. Piotrowski, P.A. SM-2 Algorithm – A Method of Optimizing the Repetition of Items. Praca oryginalna opisująca algorytm powtórek przestrzennych, opublikowana w ramach supermemo.net. Dostęp online: https://supermemo.com/en/archives1990-2015/english/ol/sm2 [dostęp: 05.12.2026]. \
  2\. Wozniak, P.A. Optimization of Learning. Doctoral dissertation, University of Technology in Poznań, 1990.
]
#sub-heading("Testowanie oprogramowania")
#par(justify: false)[
  1\. Playwright – Reliable end-to-end testing for modern web apps. Microsoft Corporation. Dostęp online: https://playwright.dev/docs/intro [dostęp: 05.12.2026]. \
  2\. Vitest – A blazing fast unit test framework powered by Vite. Vitest Team. Dostęp online: https://vitest.dev/guide/ [dostęp: 05.12.2026].
]
#sub-heading("Metodologie zwinne")
#par(justify: false)[
  1\. Schwaber, K., Sutherland, J. The Scrum Guide. Scrum.org, 2020. Dostęp online: https://scrumguides.org/scrum-guide.html [dostęp: 05.12.2026]. \
  2\. Beck, K. i in. Manifesto for Agile Software Development. 2001. Dostęp online: https://agilemanifesto.org [dostęp: 05.12.2026].
]
#sub-heading("Model dystrybucji i płatności")
#par(justify: false)[
  1\. Stripe – Financial infrastructure for the internet. Stripe, Inc. Dostęp online: https://stripe.com/docs [dostęp: 05.12.2026]. \
  2\. Software as a Service (SaaS) – NIST Definition of Cloud Computing. National Institute of Standards and Technology, Special Publication 800-145, 2011.
]
#sub-heading("Zarządzanie zadaniami i współpraca zespołowa")
#par(justify: false)[
  1\. Trello – A visual collaboration tool. Atlassian Corporation Pty Ltd. Dostęp online: https://trello.com/guide [dostęp: 05.12.2026].
]

#pagebreak()

#par(justify: false)[
  #text(weight: "bold")[Załączniki]
]
#par[
  Wersja końcowa raportu będzie zawierać aktualne zrzuty ekranu z platformy. Każdy kadr
  dokumentuje wynik opisany w rozdziale 5, więc załączniki stanowią dowód, a nie dekorację.
  Zrzuty wykonamy po zamrożeniu kodu, na danych demonstracyjnych i w języku polskim.
]

#block[
  #set text(size: 10pt)
  #table(
    columns: (9mm, 40mm, 92mm, 14mm),
    align: (left + horizon, left + horizon, left + horizon, left + horizon),
    table.header(
      [*Nr*], [*Widok*], [*Co dokumentuje*], [*Rozdz.*],
    ),
    [1], [`/app`], [Pulpit studenta: karty do powtórki, kontynuacja nauki, najbliższe zadania i aktywność. Stan z dwiema taliami i jednym zadaniem.], [5a],
    [2], [`/app/flashcards`], [Lista talii z widocznością prywatną i grupową, liczbą kart i akcjami. Jedna talia udostępniona grupie.], [5d, 5e],
    [3], [`/app/study/learn`], [Nauka fiszek, dwie klatki: pytanie oraz odpowiedź z przyciskami oceny trudności, postęp sesji i seria dni.], [5e],
    [4], [`/app/study/session/quiz/…`], [Quiz z licznikiem czasu oraz ekran wyników z rozbiciem punktów na pytania.], [5f],
    [5], [`/app/stats`], [Statystyki: aktywność dzienna, rozkład stanu kart, słabe punkty, czas nauki i krzywa retencji.], [5h],
    [6], [`/app/ai`], [Agent Q: odpowiedź z widocznym wywołaniem narzędzia i blokiem wygenerowanych fiszek gotowych do zapisania.], [5g],
    [7], [`/app/ai` tryb tutora], [Tutor: jedno pytanie, ocena odpowiedzi i postęp 1/5. Motyw ciemny, widok mobilny 390×844.], [5g],
    [8], [`/edu/quizzes/new`], [Kreator quizu: pytanie jednokrotnego wyboru, punkty i kolejność, obok podgląd banku pytań.], [5f],
    [9], [`/edu/assignments/…/results`], [Wyniki zadania: rozkład punktów, lista studentów i pytania problematyczne.], [5f, 5h],
    [10], [`/manage/members`], [Członkowie organizacji: role, grupy i status zaproszeń.], [5c, 5d],
    [11], [`/manage/seats`], [Rozliczanie miejsc: pula, przypisania i dzienne zużycie.], [5i],
    [12], [`/pricing` i `/checkout`], [Cennik z limitami planów oraz ekran płatności w trybie symulatora i historia transakcji.], [5i],
    [13], [Panel admina: `/orgs`, `/users`], [Organizacje, plany, flagi funkcji i użytkownicy z nadpisaniem planu.], [5j],
    [14], [Staging i CI], [Pasek „Staging”, przebieg wdrożenia gałęzi głównej oraz tablica Grafany ze śladami i metrykami.], [5k],
  )
]

#par[
  Zasady kadrów: dane demonstracyjne bez osób rzeczywistych; interfejs w języku polskim;
  motyw jasny, o ile opis nie mówi inaczej; desktop 1440×900, telefon 390×844. Pozycje 3, 4,
  12 i 14 to pary kadrów. Każdy kadr dostanie podpis „Rys. N” i zdanie z kolumny „Co
  dokumentuje”, a na stronę wejdą dwa kadry.
]

