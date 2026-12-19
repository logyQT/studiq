# Flashcard Scheduling: SM-2 and Cram

> One source for the rating → schedule mapping (#606, decision 5); every rule cites code in this tree.

## Purpose and scope

Written for developers, reviewers and QA.

| Mode     | Entry point                                                                                                                                               | Server mode      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `learn`  | `/app/study/learn` offers the review entry when a card is due, and the new-card entry when the daily budget has room. Either entry starts its own session | `review`         |
| `review` | `/app/study/session/review`                                                                                                                               | `review`         |
| `cram`   | `/app/study/cram` → `/app/study/session/cram`                                                                                                             | `cram`           |
| `quick`  | none                                                                                                                                                      | `quick` (unused) |

`learn` and `review` share one server mode: `review` and `new` both map to
`mode: 'review'` (`apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx:55-59`;
entry: `apps/web/src/components/study/learn-content.tsx:68`, `:72`). The client sends only
`review` or `cram`; `quick` is accepted but unused
(`packages/server/src/models/flashcard-practice.model.ts:82`; `session-client.tsx:435`).

## The two state stores

| Table                    | Role                                    | Columns that drive behaviour                                                                                                                                                              |
| ------------------------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flashcard_review_state` | The schedule, one row per user and card | `easiness_factor`, `interval_days`, `interval_unit`, `repetitions`, `learning_state`, `learning_step`, `sm2_lapse_count`, `is_leech`, `leech_stage`, `leech_rest_until`, `next_review_at` |
| `flashcard_practice`     | Append-only answer log                  | `was_correct`, `confidence_level`, `practiced_at`, `session_id`                                                                                                                           |

A new row starts at `easiness_factor = 2.5`, `interval_days = 0` and
`repetitions = 0` (`supabase/migrations/20260603060842_flashcards_sm2.sql:5-8`).
`interval_days` is a magnitude, and `interval_unit` says minutes for steps or days
for review (`supabase/migrations/20261025181205_review_state_interval_unit.sql:1-6`).
`sm2_lapse_count` is an internal scheduling and leech signal: it counts rating-1
answers on a **graduated** card only
(`supabase/migrations/20261109120000_rename_lapse_count_to_sm2.sql:8-9`). It is not
„Pomyłki", which counts `was_correct = false` rows in `flashcard_practice`
(`flashcard-practice.service.ts:851`); a new card rated „Nie pamiętam" shows one
mistake and keeps `sm2_lapse_count = 0` (`qa/cases/STU-07.md:35-37`).

## Rating → schedule

The study client sends a 1–4 confidence level
(`apps/web/src/components/flashcards/flashcard-review.tsx:64`); the API accepts
1–5 (`packages/server/src/models/flashcard-practice.model.ts:23-28`). The service
converts it to a 1–4 rating:
`≤1 → 1`, `<3 → 2`, `<4 → 3`, else `4`, and a missing level becomes `3`
(`flashcard-practice.service.ts:40-45`, `:451`). EF uses the canonical SM-2 update
(`packages/server/src/services/flashcard-spaced-repetition.service.ts:71-74`, `:82-86`):
`EF + 0.1 − (5 − q)(0.08 + (5 − q) 0.02)`, `q` from `{1: 0, 2: 2, 3: 3, 4: 5}`
(`flashcard-spaced-repetition.service.ts:71-74`), clamped at 1.3 and rounded to two
decimals. The interval uses the pre-update EF; the EF delta applies afterwards.

**Review card** (`learning_state = 'review'`), with `base = max(1, interval_days)` and
the pre-update EF:

| Rating           | New interval                                    | EF delta | Lapse (review card only) |
| ---------------- | ----------------------------------------------- | -------- | ------------------------ |
| 1 „Nie pamiętam" | relearning, step 0, `learning_steps[0]` minutes | −0.80    | +1                       |
| 2 „Trudne"       | `max(base + 1, round(base × 1.2))` days         | −0.32    | none                     |
| 3 „Dobrze"       | `max(Hard + 1, round(base × EF))` days          | −0.14    | none                     |
| 4 „Łatwe"        | `max(Good + 1, round(base × EF × 1.3))` days    | +0.10    | none                     |

The ordering guards (`base + 1`, `Hard + 1`, `Good + 1`) run before `MAX_INTERVAL_DAYS`
(365), so Hard < Good < Easy holds unless the cap ties them at 365. `repetitions`
increments on every passing review; it no longer selects the interval. The old fixed
1-day and 6-day review steps are gone.

**New, learning or relearning card**:

| Rating           | Result                                                                 | EF delta |
| ---------------- | ---------------------------------------------------------------------- | -------- |
| 1 „Nie pamiętam" | stays in the current state, step 0, `learning_steps[0]` minutes        | −0.80    |
| 2 „Trudne"       | stays on the same step, `round(step × 1.5)` minutes                    | −0.32    |
| 3 „Dobrze"       | next step in minutes; on the last step graduates to review with 1 day  | −0.14    |
| 4 „Łatwe"        | graduates to review with 4 days (`EASY_GRADUATION_DAYS`) from any step | +0.10    |

Graduation sets `repetitions = 1` (`flashcard-spaced-repetition.service.ts:207-229`).

Mechanics, all in `flashcard-spaced-repetition.service.ts`:

- **1** on a review card enters relearning at step 0 and adds one lapse
  (`:160-175`); in learning or relearning it sets step 0 and delays by the
  first learning step (`:107-120`).
- **2** holds the step and delays by `round(step × 1.5)` (`:121-135`).
- **3** advances or graduates on the last step (`:136-153`).
- **4** graduates from any step (`:154-155`, `:207-229`).

A review card rated **2**, **3** or **4** takes the multiplier table above with the
pre-update EF (`:159-205`); the guards and the 365-day cap are `:184-188`. The due date
is that day at local midnight (`:190-192`).

### Constants

| Constant                | Value                                                 | Source                                                               |
| ----------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| Learning steps, new/day | `learning_steps` `{1,10}` min; `new_cards_per_day` 20 | `supabase/migrations/20260620000002_user_study_settings.sql:4`, `:7` |
| Review multipliers      | `HARD_MULTIPLIER = 1.2`, `EASY_BONUS = 1.3`           | `flashcard-spaced-repetition.service.ts:12-13`                       |
| Easy graduation         | `EASY_GRADUATION_DAYS = 4`                            | `flashcard-spaced-repetition.service.ts:16`                          |
| Interval cap and fuzz   | `MAX_INTERVAL_DAYS` 365, `FUZZ_MIN_INTERVAL_DAYS` 3   | `flashcard-spaced-repetition.service.ts:35-36`                       |
| Leech threshold         | `leech_threshold`, default 8                          | `supabase/migrations/20260620000002_user_study_settings.sql:8`       |

Learning steps are per-user data: the array length is the step count
(`flashcard-spaced-repetition.service.ts:104`), every write reads it
(`flashcard-practice.service.ts:456`), and `daily_review_goal` (default 0 = off,
`supabase/migrations/20260629000005_daily_stats.sql:2-3`) caps no session: no code
path reads it to limit a session, only to return it to the client
(`flashcard-practice.service.ts:382`).

`new_cards_per_day` is the one scheduling setting a student changes: 0 to 500, where 0
pauses new cards. The student sets it in the daily study settings card on the Learn page, with
`PUT /api/v1/flashcards/practice/settings` (#1352). The body names `dailyReviewGoal`,
`newCardsPerDay` or both, and a field that is not in the body does not change. The remaining
budget of the day is `max(0, new_cards_per_day - new_cards_introduced)`, so a limit that drops
below the number of cards introduced today leaves 0 and undoes nothing.

**Fuzz.** `getFuzzRangeDays` returns 0 below 3 days, and otherwise
`max(1, min(round(interval × 0.05), 3))` (`flashcard-spaced-repetition.service.ts:47-50`):
±1 day at 3–29 days, ±2 at 30–49, ±3 from 50. It applies only to a `review` write
with a range above zero (`flashcard-practice.service.ts:484-489`), so an interval
below 3 days never fuzzes. `pickLoadBalancedDate` picks the day with the fewest cards
due, with ties toward the natural date (`flashcard-practice.service.ts:555-599`).

**Leech.** `checkLeech` is `lapseCount >= threshold`
(`flashcard-spaced-repetition.service.ts:67-69`), so `is_leech` turns true at the
threshold lapse and stays true. The stage advances only when a write increases the
lapse count and the new count reaches the threshold
(`flashcard-practice.service.ts:470-473`). Rest dates come from
`LEECH_REST_DAYS = [7, 30]` (`flashcard-spaced-repetition.service.ts:9`; used at
`flashcard-practice.service.ts:477-481`):

| Stage | Trigger                          | Effect                                                             |
| ----- | -------------------------------- | ------------------------------------------------------------------ |
| 1     | threshold lapse (8th by default) | `leech_rest_until = now + 7 d`                                     |
| 2     | next qualifying lapse            | `leech_rest_until = now + 30 d`                                    |
| 3     | third qualifying lapse           | no rest date, plus a `suspended_cards` row with `reason = 'leech'` |

A correct answer never clears a rest, and `get_due_flashcards` excludes a card while
`leech_rest_until` is in the future or while it has a `suspended_cards` row
(`supabase/migrations/20261128120000_flashcard_leech_cooldown_suspension.sql:115-118`, `:131-138`).
A restore deletes the suspension row and resets `sm2_lapse_count`, `leech_stage`,
`is_leech` and `leech_rest_until`, but leaves `next_review_at`
(`packages/server/src/services/flashcard.service.ts:336-350`).

## The session lifecycle

A card with no `flashcard_review_state` row enters as `new`, step 0, EF 2.5, zero
lapses (`flashcard-practice.service.ts:453-463`). It climbs the learning steps and
graduates on the last step or on „Łatwe"; a graduated card rated „Nie pamiętam"
drops to relearning and climbs again (`flashcard-spaced-repetition.service.ts:94-157`).

### Worked example

A new card, rated „Dobrze" (confidence 3), default steps `{1,10}`, default EF 2.5:

1. The input is `new`, step 0, EF 2.5, interval 0, repetitions 0, lapses 0
   (`flashcard-practice.service.ts:453-463`); `handleNew` reuses the learning path
   at step 0 (`flashcard-spaced-repetition.service.ts:94-96`). The card moves to
   step 1 with a delay of `learning_steps[1] = 10` minutes (`:136-153`), and EF
   becomes `2.5 − 0.14 = 2.36`.
2. The row holds `learning_state = 'learning'`, `learning_step = 1`,
   `interval_days = 10`, `interval_unit = 'minutes'`, `repetitions = 0` and
   `next_review_at = now + 10 min` (`flashcard-practice.service.ts:492-517`), and
   `new_cards_introduced` increases by one (`:535-541`).
3. A second „Dobrze" reaches the last step and graduates: `review`, 1 day,
   repetitions 1, EF `2.36 − 0.14 = 2.22`, due at local midnight tomorrow
   (`flashcard-spaced-repetition.service.ts:136-138`, `:207-229`). Easy instead
   graduates to 4 days with EF `2.36 + 0.10 = 2.46`.

## Cram

Cram is side-effect free: `log` returns `{ practice: null, reviewState: null }` and
`batch` returns `{ success: true, results: [] }` for `mode === 'cram'`, both before
any database statement (`flashcard-practice.service.ts:156-160`, `:194-197`). The
issue's option A planned to log cram answers with a mode tag; **what shipped is zero
rows**: no practice row, no review-state write, no `new_cards_introduced` bump, and
no `user_daily_activity` row, because the reviews counter is a trigger on
`flashcard_practice` insert (`supabase/migrations/20260629000005_daily_stats.sql:32-36`).
History is the `flashcard_study_sessions` row, `mode = 'cram'`
(`flashcard-practice.service.ts:948-969`).

| Rating | Label                  | Queue effect                                  |
| ------ | ---------------------- | --------------------------------------------- |
| 1      | „Nie pamiętam (reset)" | re-queue after 4 other cards, else at the end |
| 2      | „Trudne (zostań)"      | re-queue after 2 other cards, else at the end |
| 3      | „Dobrze (dalej)"       | drop the front card                           |
| 4      | „Łatwe (zakończ)"      | drop the front card                           |

`cramActionForRating` maps the buttons and `applyCramAction` performs the change
(`apps/web/src/lib/cram-queue.ts:28-60`). Both „Nie pamiętam" and „Trudne"
re-queue after a bounded number of other cards, because keeping the same card at
the front blocks progress through the deck (#1966); a single-card queue keeps its
only card. „dalej" and „zakończ" share an effect and differ in intent (`:38-41`). An empty
queue ends the session and opens the summary
(`session-client.tsx:555-565`, `:775-789`), which offers „Wkuj ponownie" and
„Powrót do wkuwania"
(`apps/web/src/components/flashcards/session-summary-dialog.tsx:51-52`;
`apps/web/src/i18n/messages/pl.json:2400`, `:2403`).

## What the UI shows

Both places use one format, `Następna powtórka: <locale date> · <interval>`
(`apps/web/src/i18n/messages/pl.json:2015`, `:2431`). `formatDateTime` prints the
locale's short month plus hours and minutes (`apps/web/src/lib/datetime.ts:26-33`),
and the interval is the stored magnitude with its unit (`pl.json:2429-2430`).

| Place              | What it shows                                                                                                                                                                                                   | Source                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Study card         | the next-review line, once the **loaded** card has `reviewState.nextReviewAt`; the value is the schedule fetched with the queue, so for a due card it is in the past and does not reflect the rating just given | `session-client.tsx:842-853`, `:928-935`                  |
| Stats table row    | state, attempts, accuracy, EF, interval — no review date                                                                                                                                                        | `apps/web/src/components/stats/flashcards-tab.tsx:86-115` |
| Stats expanded row | repetitions, learning step, „Pomyłki", last practiced, the line, rest/restore                                                                                                                                   | `flashcards-tab.tsx:139-192`                              |

Known gaps, not intent: the line has **no relative form** (the decision asked for
„za 1 min" plus an absolute time), **a new card shows no line** because it has no
`reviewState` and the card reads the state loaded with it, and the all-caught-up
panel shows no date either (`pl.json:2394-2395`).

## Code map

| Rule                             | Where                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Rating conversion and EF update  | `flashcard-practice.service.ts:40-45`, `:451`; `flashcard-spaced-repetition.service.ts:71-74`, `:82-86` |
| Learning, relearning, graduation | `flashcard-spaced-repetition.service.ts:94-157`, `:207-229`                                             |
| Review intervals and cap         | `flashcard-spaced-repetition.service.ts:159-205`                                                        |
| Fuzz range, load balancing       | `flashcard-spaced-repetition.service.ts:47-50`; `flashcard-practice.service.ts:484-489`, `:555-599`     |
| Rating hints and exact days      | `apps/web/src/lib/rating-hints.ts:39-47`, `:54-83`, `:86-95`                                            |
| Leech stage, rest, restore       | `flashcard-practice.service.ts:470-481`, `:521-533`; `flashcard.service.ts:336-350`                     |
| Schedule write, new-card budget  | `flashcard-practice.service.ts:492-517`, `:535-541`, `:315-356`                                         |
| Cram early return, session row   | `flashcard-practice.service.ts:159`, `:238`, `:1095-1112`                                               |
| Cram queue                       | `apps/web/src/lib/cram-queue.ts:28-60`                                                                  |
| Next-review line                 | `session-client.tsx:1154-1160`; `flashcards-tab.tsx:164-171`                                            |

Column definitions and defaults: `20260603060842_flashcards_sm2.sql:2-11`,
`20260620000001_extend_review_state.sql:7-12`,
`20261025181205_review_state_interval_unit.sql:4-6`,
`20261109120000_rename_lapse_count_to_sm2.sql:5-9` and
`20261128120000_flashcard_leech_cooldown_suspension.sql:19-26`, all in
`supabase/migrations/`.

## Where the contract is proven

**Cram, integration.** `__tests__/integration/flashcard-practice.test.ts:600-779`
asserts that a cram batch returns `{ success: true, results: [] }` with no practice
row, review-state row, `user_daily_activity` count or budget burn (`:677-715`); that
a finished cram session writes one `flashcard_study_sessions` row with
`mode = 'cram'` (`:717-749`); that an unknown mode is a 422 (`:751-764`); and that
the same batch without `mode` writes one practice row and one review state
(`:766-778`).

**Cram, unit.** `__tests__/unit/lib/cram-queue.test.ts:4-75` asserts each action's
queue result, the bounded reinsert positions, the no-mutation and empty-queue rules, the rating map and the
out-of-range fallback to `remove`.

**Schedule and cram, QA.** `qa/cases/STU-07.md` rates one new card „Łatwe" and one
„Nie pamiętam" and checks that the first has a larger interval and a higher EF, that
the second shows one „Pomyłki" entry while its `sm2_lapse_count` stays 0, and that
the next-review line matches the rating (`qa/cases/STU-07.md:33-38`, `:48-51`).
`qa/cases/STU-08.md` runs two full cram rounds and checks that
`practice/states.practicedCards` stays 0, every card keeps `reviewState: null`, and
the summary offers both buttons (`qa/cases/STU-08.md:43-46`, `:64-71`).
