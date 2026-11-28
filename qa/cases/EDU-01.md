# EDU-01 — Pulpit nauczyciela (/edu)

- id: EDU-01
- priority: P2 ważny
- module: EDU – Panel nauczyciela (/edu)
- section: Pulpit i nawigacja
- prereqs: none
- source: StudiQ Dokument Testera v1.3

## Prerequisite (verbatim)

Zalogowany teacher-classroom@dev.local.

## Seed (QA-suite tenant)

Automatyzacja nie używa konta `teacher-classroom@dev.local`. Przypadek dostaje własny tenant:

- Profil `content` (`__tests__/qa/profiles/EDU-01.json`): organizacja `qa-edu-01-<suffix>`, domyślna
  grupa `G1`, konta `manager` (admin), `teacher` (edukator, rola organizacyjna `teacher`) i
  `student` (uczeń grupy `G1`).
- Plan: **wyłącznie nauczyciel** ma osobisty plan `pro`. `stats.insights` jest przenośne
  (`personalPortable`), a plan organizacji tego tenanta go nie zawiera, więc sekcje „Wyniki grup” i
  „Ostatnia aktywność” renderują treść, a karty „Studenci” i „Podejścia (30 dni)” pokazują liczby,
  nie kreskę i nie kartę planu.
- Seed: `bun run env:run -- bun scripts/qa-tenant.ts EDU-01 --fresh --attempts 1 --repeats 1`.
  Klucz tenanta: `tenantKey('qa/cases/EDU-01.md', 'EDU-01#<run>', 'qa-shared')`; identyfikatory
  organizacji, grupy i kont pochodzą z `tenantId(key, entity)`.
- Liczby: spec tworzy przez API produktu 3 pytania w jednym banku i 2 fiszki w jednej talii, a potem
  porównuje karty z `/api/v1/stats/teacher` i `/api/v1/stats/teacher/groups?days=30`. „Studenci” to
  liczba uczniów grup (seedowany student), „Podejścia (30 dni)” to 0, bo tenant nie ma podejść.
  Bank, talia i utworzone wiersze są własnością tego tenanta; spec usuwa je na starcie, więc powtórny
  przebieg startuje od tych samych liczb.

## Steps

1. Otwórz /edu.
2. Sprawdź karty: Łączna liczba pytań, Fiszki, Studenci, Podejścia (30 dni).
3. Sprawdź sekcje: Wyniki grup, Ostatnia aktywność, Pytania do przeglądu, Pierwsze kroki.
4. Użyj „Szybkich akcji”: Utwórz pytanie, Utwórz fiszkę.

## Expected result

- Nagłówek „Panel Nauczyciela” (okruszek) i cztery karty z wartościami zgodnymi z danymi: liczba
  pytań i fiszek równa listom, „Studenci” to liczba uczniów w grupach, „Podejścia (30 dni)” to
  ukończone próby z ostatnich 30 dni.
- Każda szybka akcja prowadzi do właściwego widoku (`/edu/questions`, `/edu/flashcards`).
- Sekcje dashboardu pokazują dane albo czytelny stan pusty („Brak ukończonych podejść w ostatnich 30 dniach.”,
  „Nic się jeszcze nie wydarzyło.”, „Żadne pytanie nie wymaga teraz uwagi.”) — nigdy błąd ani pustą kartę.
- Karta „Pierwsze kroki” pokazuje postęp onboarding — w tym tenancie „Gotowe!”, bo treści, grupa i
  członkowie istnieją — i nie zasłania kart.

## Reconciliation (QA-suite)

The v1.3 case named five cards („Testy”, „Podejścia studentów”, „Średni wynik”) and four quick
actions („Zaproś studentów”, „Utwórz test”). The product replaced that layout: #292 removed the
classroom flow, and #654 shipped the dashboard surface now on the page (group performance, activity
feed, problem questions). The reconciled expectations above describe the shipped dashboard, and the
section and empty-state copy is the copy the page renders („Wyniki grup”, „Pytania do przeglądu”);
the numbers are asserted against the tenant's own data, not a fixture total.
