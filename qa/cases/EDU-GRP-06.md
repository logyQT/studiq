# EDU-GRP-06 — Strona grupy: członkowie i role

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
2. W sekcji „Członkowie” kliknij „Dodaj członków”, wyszukaj osobę i dodaj ją, a potem zapisz.
3. W sekcji „Role w grupie” zmień rolę osoby i zapisz.
4. W sekcji „Członkowie” usuń inną osobę i zapisz.
5. Otwórz stronę na telefonie (390 px).
6. Otwórz tę samą grupę jako osoba bez uprawnień do zarządzania.

## Expected result

- Lista nie ma już okna „Zarządzaj członkami”: akcja wiersza prowadzi na stronę grupy.
- Nagłówek pokazuje nazwę, opis oraz liczniki członków i nauczycieli; edycja nazwy i opisu
  odbywa się na stronie i wymaga `group.manage`.
- Sekcje „Członkowie” i „Role w grupie” zapisują się niezależnie; zapis sekcji ról nie
  zostaje cofnięty przez późniejsze usunięcie członka.
- Przy 390 px nie ma poziomego przewijania, a kontrolka roli jest w całości widoczna.
- Osoba bez uprawnień widzi skład i role bez kontrolek zapisu; interfejs pokazuje liczniki i
  informację, że nazwiska nie są jej udostępnione.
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
- Sekcja „Członkowie” dodaje `users.student` (rola organizacyjna `member` → domyślnie
  Członek) i `users.teacher2` (rola `teacher` → domyślnie Nauczyciel), co daje liczniki
  2 członków i 1 nauczyciela.
- Sekcja „Role w grupie” zmienia ucznia na Nauczyciela; następnie sekcja „Członkowie”
  usuwa `users.teacher2`, a uczeń pozostaje Nauczycielem — to dowód, że zapisy sekcji nie
  nadpisują się nawzajem (PUT składu jest całościowy).
- Faza tylko do odczytu: `users.student` (rola organizacyjna `member`, `group.read` bez
  `group.member.manage`) otwiera stronę bez kontrolek zapisu; `GET /organization/members`
  zwraca mu pustą listę, więc strona pokazuje liczniki i notę o ukrytych nazwiskach.
- Spec: `__tests__/qa/EDU/EDU-GRP-06.spec.ts`, projekt `__tests__/qa/playwright.qa.config.ts`,
  `NEXT_LOCALE=pl`, potem `en` na tej samej stronie.
- Izolacja: test czyta i zapisuje wyłącznie wiersze swojego tenanta (organizacja, jej
  członkowie, jej grupy i składy grup). Nie dotyka flag funkcji, katalogu planów, ustawień
  admina ani wierszy singletonowych.
