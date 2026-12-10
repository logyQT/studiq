# Mutation gate: plan and limits

Status: layer 2 shipped in the `mutation` CI job. Layer 1 predates it. Layer 3 is
an open plan, not a commitment.

## What it measures

A test can be green with and without the line it claims to guard. That state is
invisible to a normal suite: the line is covered, the assertion runs, and the
value it checks is never the value the mutation changes. Three such guards merged
green in one review wave — an authorship filter, a permission gate and a
`SECURITY INVOKER` posture — and the only reason anyone found them was a person
deleting a line and re-running a test by hand.

The mutation gate does that deletion mechanically. It breaks one added line, runs
the test that reaches it, and reports the result:

| outcome     | meaning                                                            |
| ----------- | ------------------------------------------------------------------ |
| `KILLED`    | a covering test failed, so the line is pinned                      |
| `SURVIVED`  | every covering test passed, so the line is not pinned              |
| `ERROR`     | the run proved nothing (timeout, no report, a revert that failed)  |
| `UNCOVERED` | no unit test reaches the module, so there is nothing to run        |
| `SKIPPED`   | the run cap was reached, or a previous row left the worktree dirty |

Only `SURVIVED`, `ERROR` and `SKIPPED` fail a run. `UNCOVERED` is reported and
does not fail in v1: a module with no unit test is a coverage gap, and a gate that
fails on it would demand a test for every helper before it can check the code that
is there. `ERROR` is never a pass, and neither is a `SKIPPED` row: a mutant the
harness could not judge is a blind spot, not a proof. The cap therefore fails
closed — the summary names how many rows were not judged and why.

`UNCOVERED` and `SURVIVED` are different answers, and the difference is where the
work is:

- `UNCOVERED` — no unit test imports the module. Add a test, or accept the gap.
- `SURVIVED` — every unit test that imports the module still passes after the
  break. The tests exercise the module but not this line, which is the defect the
  gate exists for.

`UNCOVERED` is also the gate's known bypass. Delete the unit test that imports a
module and its lines become `UNCOVERED`, which passes; a survivor becomes a gap
nobody has to fix. The per-PR gate cannot close that on its own: it reads the
import graph of the tree the PR ships. The declared-table layer (layer 1) is the
fix — a PR that touches a guard quotes its own mutation row, and the row names
the test it runs, so deleting that test leaves the row red.

## Three layers

1. **Declared table (done).** `bun run mutate --spec <mutations.json>` runs a
   table of `{file, find, replace, test, name}` rows. A PR body quotes the table,
   and any reviewer can replay it. This layer is precise and unbounded: a human
   writes the mutation that matters. It is also manual, so it covers only the PRs
   where someone remembers.

2. **Diff sampler (this change).** `bun run mutation:diff` reads the PR's own
   diff and applies a fixed operator table to the added product lines. No table is
   written and no line is chosen by hand, so the layer runs on every PR. It is
   coarse: a sampled line is a line, not a claim, and a `SURVIVED` row says "look
   here", not "this is a bug".

3. **Weekly hot list (not built).** Run the sampler over the last week's merged
   commits and publish the survivors that recur — the same line surviving across
   several PRs is a test that no one will fix from a per-PR report. This layer
   needs a stable way to compare runs across bases, which the per-PR sample key
   does not give.

## Knobs and budgets

| knob                  | default  | what it bounds                                        |
| --------------------- | -------- | ----------------------------------------------------- |
| `--base`              | required | the PR base commit; the diff is `<base>...<head>`     |
| `--head`              | `HEAD`   | the head to read                                      |
| `--max`               | 25       | sampled mutants per run                               |
| `--pr`                | 0        | the number in the sample key; CI passes the PR number |
| `--timeout`           | 60 s     | one vitest run; a timeout is `ERROR`                  |
| `--cap`               | 12 min   | the whole run; remaining rows are `SKIPPED` and fail  |
| job `timeout-minutes` | 20       | install, sample and report, with headroom             |

Scope is fixed in the script: added lines under `packages/server/src/**` and
`apps/web/src/lib/**`, never `*.test.*`, `*.spec.*` or `__tests__/**`.

The budget rule is `--max` > the number of changed production files, and larger
still for a diff whose guards sit deep in a big file. When `--max` is below the
file count, the run takes the lowest file keys, prints the dropped-file count and
says so in the summary; the diff is then only partly covered.

The sample is deterministic and **per file**: every changed production file
gets one mutant before any file gets a second, so a 35-line file cannot spend the
whole budget on its integer bounds while a guard waits behind them. Files are
ordered by `sha256("<pr>|<file>")`; within a file, a dropped row filter ranks
first, then a boolean or comparison on a line that also reads as a condition
(`if (`, `&&`, `||`, `?`, `.eq(`, `.in(`, `.lt(`, `.gt(`, `.filter(`), then the
rest; ties break on `sha256("<pr>|<file>|<line>")`. Both keys exclude the diff
position, so a force-push that reorders commits does not reshuffle the mutants a
reviewer already read. When `--max` is below the number of changed files, the
lowest file keys are taken and the run prints how many files were dropped.
`--pr 0` (a local run) and the CI run of the same diff sample different lines by
design; the key needs the PR to be stable.

Example: the reference PR has 44 candidates in 4 files. The three small files
hold 4, 3 and 2 candidates, so at `--max 25` they exhaust after two or three
rounds and the fourth file takes 16 of the slots — enough to reach its guard at
rank 12 of 35.

Measured on the reference PR (#1872, base `745f4a5`, head `587612b1`): 382 added
product lines, 44 candidates in 4 files, and the 25-row run takes 52 s here. A
run over a merged HEAD (the same PR plus everything `main` added since its base)
has 207 candidates, and the 25-sample takes ~45 s.

## Operators

Operators are token swaps or one structural rewrite on one line, never generated
text:

- `&&` ↔ `||`
- `>=` → `>`, `<=` → `<`
- `===` → `!==`, `!==` → `===`
- `??` → `||`
- `+` → `-` in a numeric context only
- an integer literal +1
- `true` ↔ `false`
- `return <expr>;` → `return null;`
- a dropped row filter from a builder chain (`.eq`, `.neq`, `.in`, `.is`,
  `.not`, `.or`, `.filter`, `.match`, `.like`, `.ilike`, `.contains`,
  `.containedBy`, `.overlaps`, `.gt`, `.gte`, `.lt`, `.lte`)
- a one-line negated guard whose condition becomes `false` —
  `if (!(await can(ctx, Permission.QUIZ_READ))) return …;` becomes
  `if (false) return …;`. This is the permission-gate shape #1719 added, and no
  token swap reaches it. A block guard is left alone: its own `return …;` stands
  on a line the `return-to-null` operator already breaks.

The dropped row filter is the operator the wave needed: the authorship filter at
`packages/server/src/lib/question-batch.ts:56` is a `.eq('created_by', ctx.userId)`
line, and no token swap can reach it. Dropping a row filter is still a structural
change — the query loses a scope — not a random edit.

A line offers one mutant: the table is ordered, so a line with `&&` and `>=` gets
the conjunction. That keeps the sample key `(file, line)` unique.

A row mutates the sampled occurrence alone. The line's text grows with the
neighbouring lines until it occurs once in the file, so a line that also stands in
an older function cannot borrow that function's test: a `KILLED` means the tests
pin the sampled line. A line whose block was already unique keeps its one-line
mutation.

## Witness selection

The covering tests come from a static import graph over `packages/server/src`,
`packages/authz/src`, `packages/ui/src`, `apps/web/src` and `__tests__`, resolved
through the repo aliases (`@studiq/*`, `@/`, `@admin/*`, `#test/*`, `#root/*` and
relative specifiers). Every unit test in path order that reaches the module,
transitively, is a witness; they run in one vitest invocation per mutant, so the
cost stays at the three runs a kill already pays.

Two deliberate choices:

- **Over-broad is safe, under-broad is not.** An unrelated unit test cannot fail
  on an unrelated mutant, so a distant witness costs time and nothing else. A
  missing witness turns a real defect into `UNCOVERED`, and one witness alone
  turns a pinned line into a fictional `SURVIVED`.
- **Integration tests are not witnesses in v1.** They need a live database, and
  this job must run on a bare runner. A module only an integration test reaches is
  `UNCOVERED`, with that reason in the row. The witness filter accepts
  `.test.ts`, `.test.tsx`, `.spec.ts` and `.spec.tsx` under `__tests__/unit`.

## Roll-out

1. **Now.** The `mutation` job runs on pull requests that touch the scanned
   surface, fails on `SURVIVED`, `ERROR` and `SKIPPED`, publishes the NDJSON
   artifact and the step summary. It is not a required context.
2. **After a stable week.** Read the survivor rate. A high rate is expected at
   first: the reference PR's 25-row run reports 19 `SURVIVED` and 6 `KILLED`,
   which is the honest state of its added lines, not a sampler fault.
3. **Then the ledger.** Some survivors are equivalent mutants — a `return null;`
   that the type system already forbids, a bound no input can reach. Record them
   in a ledger with the reason, keyed by `(file, line, operator)`, and skip a row
   that matches an entry. The ledger is the next step and is **not** in this
   change: without a week of real rows, an entry would be a guess.
4. **Only then** consider a required check. That is the operator's step.

## How to run it

```bash
bun run mutation:diff -- --base origin/main --head HEAD --max 5
bun run mutation:diff -- --base origin/main --max 0          # sample nothing
bun run mutation:diff -- --base origin/main --summary /tmp/mutation.md --json
```

Exit `0` clean, `1` a `SURVIVED` or `ERROR` row, `2` bad usage or a precondition
(the worktree is dirty, the refs do not resolve).

## Deliberately not in this change

- Stryker or any other mutation framework: a new dependency, a new config language
  and a second definition of "mutant" beside `scripts/mutate.ts`.
- A required check and any ruleset change.
- The weekly hot list and its cross-base comparison.
- The equivalent-mutant ledger.
- The declared-table extractor (turning a PR body's table into `--spec` input).
- Integration tests as witnesses.
- SQL, so a `SECURITY INVOKER` posture in `supabase/migrations/**` is never
  sampled. That is out of the scanned prefixes by design (a migration needs a
  database to judge), and the declared table cannot reach it either.
