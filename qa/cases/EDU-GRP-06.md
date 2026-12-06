# EDU-GRP-06 — Strona grupy: jeden skład i role

- id: EDU-GRP-06
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Grupy nauczyciela (/edu/groups)
- prereqs: EDU-GRP-01
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Grupa z EDU-GRP-01.

## Steps

1. Otwórz grupę z listy („Otwórz grupę”).
2. W sekcji „Członkowie” kliknij „Dodaj członków”, wyszukaj osoby, zaznacz kilka i kliknij
   „Dodaj 2 osoby”, a potem „Zapisz”.
3. W tym samym wierszu zmień rolę osoby (Nauczyciel / Członek) i zapisz.
4. Usuń inną osobę („Cofnij” cofa oznaczenie) i zapisz.
5. Otwórz stronę na telefonie (390 px).
6. Otwórz tę samą grupę jako osoba bez uprawnień do zarządzania.

## Expected result

- Lista nie ma już okna „Zarządzaj członkami”: akcja wiersza prowadzi na stronę grupy.
- Nagłówek pokazuje nazwę, opis oraz liczniki członków i nauczycieli; edycja nazwy i opisu
  odbywa się na stronie i wymaga `group.manage`.
- Skład jest jedną listą: każdy wiersz pokazuje osobę (imię/nazwisko i e-mail), kontrolkę roli
  Nauczyciel/Członek oraz usuwanie z „Cofnij”. Nie ma drugiej sekcji z tymi samymi osobami.
- Dodawanie jest zbiorcze: lista dostępnych członków organizacji z wyszukiwaniem i polem
  wyboru, a „Dodaj N osób” dodaje wszystkie zaznaczone osoby jednym działaniem.
- Nowa osoba dostaje rolę wynikającą z roli organizacyjnej: organizacyjny `teacher` →
  Nauczyciel, `admin`/`member`/rola niestandardowa → Członek. Domyślna rola jest widoczna
  w wierszu i można ją zmienić przed zapisem.
- Zapis składu jest jeden; zapis roli nie zostaje cofnięty przez późniejsze usunięcie innej
  osoby.
- Przy 390 px nie ma poziomego przewijania, a kontrolka roli jest w całości widoczna.
- Osoba bez uprawnień widzi liczniki i informację, że nazwiska nie są jej udostępnione; nie
  ma kontrolek zapisu.
- Oba języki (`pl`, `en`) mają wszystkie nowe teksty.

## Seed (QA-suite tenant)

```bash
bun scripts/qa-tenant.ts EDU-GRP-06 --profile org-limit --fresh
```

- Profil `org-limit` (`__tests__/qa/profiles/EDU-GRP-06.json`): admin (`users.manager`),
  dwóch nauczycieli (`users.teacher`, `users.teacher2`) i uczeń (`users.student`) oraz konta
  `invitee1`/`invitee2`, które nie są członkami organizacji.
- Nauczyciel `users.teacher` tworzy przez API pustą grupę (warunek wstępny z EDU-GRP-01) i
  zarządza nią (`manageVia: 'group.manage'`), więc widzi edycję nazwy i opisu.
- Krok 2 zaznacza `users.student` (rola organizacyjna `member` → domyślnie Członek) i
  `users.teacher2` (rola `teacher` → domyślnie Nauczyciel) i dodaje obie osoby jednym
  przyciskiem „Dodaj 2 osoby”; zapis daje liczniki 2 członków i 1 nauczyciela.
- Krok 3 zmienia ucznia na Nauczyciela w tym samym składzie; krok 4 usuwa `users.teacher2`,
  a uczeń pozostaje Nauczycielem — to dowód, że jeden zapis składu nie cofa wcześniejszej
  zmiany roli (PUT składu jest całościowy).
- Faza tylko do odczytu: `users.student` (rola organizacyjna `member`, `group.read` bez
  `group.member.manage`) otwiera stronę bez kontrolek zapisu; `GET /organization/members`
  zwraca mu pustą listę, więc strona pokazuje liczniki i notę o ukrytych nazwiskach.
- Spec: `__tests__/qa/EDU/EDU-GRP-06.spec.ts`, projekt `__tests__/qa/playwright.qa.config.ts`,
  `NEXT_LOCALE=pl`, potem `en` na tej samej stronie.
- Izolacja: test czyta i zapisuje wyłącznie wiersze swojego tenanta (organizacja, jej
  członkowie, jej grupy i składy grup). Nie dotyka flag funkcji, katalogu planów, ustawień
  admina ani wierszy singletonowych.
