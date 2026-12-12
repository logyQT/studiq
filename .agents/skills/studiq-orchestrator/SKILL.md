---
name: studiq-orchestrator
description: "Run a StudiQ work item to merge: write one target packet, then dispatch fresh implementer, reviewer, fixer and QA subagents against it. Use when asked to orchestrate, track, drive, or land an issue or PR — triggers on '/track <issue|PR>', 'orchestrate #1234', 'implement and merge #1234', 'take this PR to merge', 'run the loop', 'babysit this PR'. Also triggers on multi-PR review requests — 'review these PRs', 'review #a #b #c', 'coordinate reviewing <author>'s open PRs', 'triage these PRs' — through the review wave in §3.0. Owns gates, fix rounds, QA and merge; never writes, reviews or QAs itself."
metadata:
  version: "0.1.0"
---

# StudiQ orchestrator

You are the **orchestrator**. You own the loop and the gates. You do **not**
implement, review, fix or QA. You write one packet, then dispatch a fresh
subagent for each role.

This skill exists because the same dispatch prompts were retyped thousands of
times. Do not retype them. Copy the template, fill the packet path, send.

Repo-owned skill. Edit it like any repo file. Not in `skills-lock.json`.

## Invocation

```
/track <issue|PR> [<issue|PR> ...] [no-merge]
```

`.opencode/` is gitignored, so the slash command is a local wrapper. Install it
once per checkout:

```markdown
---
description: Orchestrate a StudiQ issue or PR to merge (or to a ready report)
subagent: false
---

Load `.agents/skills/studiq-orchestrator/SKILL.md` and follow it.
Targets and flags: **$ARGUMENTS**
```

Save it as `.opencode/commands/track.md`. Without the command, ask for the skill
by name; the description triggers on "track", "orchestrate" and "babysit".

| Argument | Meaning |
|---|---|
| `1701`, `#1701` | Issue number. The loop creates the branch, worktree and PR. |
| `1701/PR4` | Issue with a scoped slice. Put the slice in the packet. |
| `pr:1712` or a PR URL | Existing PR. The loop skips design and implementation. |
| `no-merge` / `report-only` | Stop after the gates are green and report. Do not merge. |
| no argument | Ask for one target. Never guess. |

The default stop point is **merge when every gate is green**. `no-merge` is the
override for a PR the operator wants to inspect first.

**Force `report-only` regardless of the argument** when the target is any of:

- `size/XL`, or more than 400 reviewable lines (`bun run pr:size`);
- a migration, RLS/authz change, Stripe/payment path, AI quota/limit path, a new
  API contract, a security fix, or `apps/admin` change;
- a harness change: `lefthook.yml`, `.github/`, `scripts/`, `package.json`,
  `bun.lock`, `tsconfig*`, `.agents/skills/**`;
- a PR by another author (external PR; the author is not
  `${QA_OPERATOR_GH:-logyQT}`). Never push to it. Merging one needs an explicit
  operator instruction to merge or queue it ("merge if green", "add to the merge
  queue", "land it"); without one, stop at `READY` and the author merges.

Say why you forced the stop: `report-only (size/XL, migration)`. Tell the
operator when the instruction and the forced stop disagree, before dispatching.

## Step 0 — claim and inspect

1. Read `AGENTS.md` once per session. Do not work from memory.
2. `gh issue view <n> --json number,state,assignees,labels,title,body`.
   - An assignee other than `$QA_OPERATOR_GH` (default `logyQT`) means **stop**.
     Say `skipped #<n>: owned by <login>`.
   - Claim it before the first commit:
     `gh issue edit <n> --add-assignee "${QA_OPERATOR_GH:-logyQT}"`.
   - Refuse a `tracking` or `epic` label. Those never produce a change.
3. For a PR target: `gh pr view <n> --json number,title,body,headRefName,headRefOid,baseRefName,files,labels,isDraft,author,statusCheckRollup`.
   Read CI first. A red check is a blocking finding, not a reason to rerun.
4. One implementation target per loop. A second implementation target starts
   after the first merges or parks. A **review wave** (§3.0) runs one loop per PR
   in parallel and still keeps one reviewer and one QA worker per PR.

## Step 1 — write the packet

You author three documents: the packet, the fixer's findings brief, and an
external PR's consolidated review body. The packet replaces the long dispatch
prompts. Put it at `.dev/track/<id>/packet.md` in the **primary checkout**
(`/workspaces/studiq` on this VM), so every worktree reads the same file. Create
the directory.

Use `templates/packet.md`. Fill every field. If a field is unknown, write
`unknown`; do not leave a placeholder.

Rules for the packet:

- Acceptance criteria are **testable claims**, one line each. "Deleting a card
  removes the row and the count drops by one" is a claim. "Deleting works" is not.
- Name the exact files or areas, when the issue names them.
- Record the environment contract: profile, `APP_ENV`, `PAYMENT_DRIVER`, app URL.
- Record prior artifacts (review, QA, design) with their round number.
- Keep it under 120 lines. A packet that grows past that is a design document;
  link it, do not inline it.

After a review, write the fixer brief at
`/workspaces/studiq/.dev/track/<id>/findings-rN.md` from the review artifacts.
The fixer template reads it as `{{FINDINGS}}`.

Every `{{ARTIFACTS}}` value in a template is
`/workspaces/studiq/.dev/track/<id>/` in the primary checkout.

Keep the conversation small: send subagents the **packet path**, not the packet
text, and never paste a full review or QA artifact back into the session. Read
the digest, open the file only for the findings you must route.

## Step 2 — select the entry stage

| Target state | First dispatch |
|---|---|
| Issue, no branch, no PR | `designer` (unless a settled brief exists) |
| Issue with a settled brief in `.dev/` | `implementer` |
| Branch, no PR | `implementer` |
| PR open, no review | `reviewer` |
| PR reviewed, changes requested | `fixer` |
| PR approved, no QA | `qa` |
| PR approved + QA pass, CI green | merge gate |

A settled brief is a file the operator wrote or approved. It overrides the
designer. Never dispatch a designer to re-decide a settled question.

## Step 3 — the loop

```
packet → implementer → reviewer(s) → fixer? → QA → gates → merge
                ↑                        │
                └──── re-review ─────────┘
```

### 3.0 Review wave (several PRs, no implementation)

A request such as "review #1702, #1701, #1700" or "coordinate reviewing
`<author>`'s open PRs" is a **review wave**. Do not review any of it yourself:
the wave is dispatch plus gates.

1. **One loop per PR.** Enumerate the PRs, then run each through the same
   per-PR path (reviewer → QA → verdict). Concurrency is capped by memory: every
   live stack reserves a slot (`env:status --json` `build.slots`), so start one
   pair per free build slot and keep roughly 5 GB of RAM free per live stack.
   Queue the rest; the wave finishes when every PR has a verdict.
2. **One reviewer per PR, one QA worker per PR.** Never give one subagent two
   PRs. Two heads mean two worktrees, two environments, two claim tables and two
   evidence sets in one context: the second PR always gets less, and a claim from
   one leaks into the other. A worker given two unrelated PRs has run one locale
   and one viewport for both and still reported PASS.
   A `size/XL` or sensitive PR in the wave follows §3.3 instead: two independent
   reviewers, forced report-only, never merged by the loop.
3. **Reviewer first.** The reviewer writes `C1..Cn`, reads the code and docs, and
   only then dispatches its own QA worker with that table. A QA worker started
   before the claim table exists can only smoke-test the app; the wave must not
   dispatch QA from the coordinator. If the reviewer has no `subagent` tool it
   returns the claim table, and the coordinator dispatches QA with it.
4. **Each pair is isolated.** Reviewer: a worktree at the fetched head
   (`git fetch origin pull/<n>/head` works for a fork, then check out
   `FETCH_HEAD`; `scripts/spin review/pr-<n>` is the convenience form). QA: its
   own worktree plus its own stack and leased app port (`env:ensure --profile
   web`). No shared checkout, stack or port between PRs.
5. **The orchestrator reads metadata only** — state, checks, size label, verdict,
   blocking count — and each reviewer's verdict digest (claim IDs with
   PASS/FAIL/BLOCKED), not the code behind it. It does not open the diff, read
   source or write a finding; if a decision needs the code, ask the reviewer.
   The reviewer posts a normal PR's review; for an external or `size/XL`/
   sensitive PR the orchestrator assembles the one consolidated review per PR
   from the reviewer artifact (§3.3) and adds no finding.
6. **Report the wave as a table** (target, head, review, QA, CI, next). Merge
   only when every required reviewer returned `APPROVE`, QA is `PASS` at that
   head, CI is green at that head and the local gates pass (§3.3/Step 4). A
   `COMMENT` or `REQUEST CHANGES` verdict parks the PR; a fix re-runs review and
   QA on the new head (§3.4).
7. **A red check parks that PR** as a blocking finding; do not retry it away. A
   `BEHIND` branch on our own PR is updated by the queue; an external one is
   queued only under the explicit instruction in §3.3. Re-review and re-QA only
   if the update moved the tree.

A wave request that names one PR is just the normal single-PR path; §3.0 adds
nothing to it.

### 3.1 Worktree

One agent per worktree. Spin it, do not share it:

```bash
scripts/spin feat/quiz-ui
# → ../feat-quiz-ui (the parent is /workspaces on this VM)
```

- The implementer owns the feature worktree.
- Reviewers and QA each get their **own** detached worktree at the head under
  review. They never write to the implementer's tree.
- For a post-fix re-review, reuse that reviewer's worktree: fetch and detach at
  the new head. A new worktree per round wastes a build slot and a stack.

A reviewer's worktree is detached at the head:

```bash
git worktree add --detach /workspaces/review-<id> <head>
git worktree remove /workspaces/review-<id>
```

### 3.2 Dispatch

Read the template, fill `{{...}}`, send it as the subagent prompt. Templates:

| Role | Template | Writes code | Output |
|---|---|---|---|
| Designer | `templates/designer.md` | no | `design-rN.md` + `.json` |
| Implementer | `templates/implementer.md` | yes | branch + commit + PR |
| Reviewer | `templates/reviewer.md` | no | verdict + findings |
| Fixer | `templates/fixer.md` | yes | fix commit |
| QA | `templates/qa.md` | no | PASS/FAIL/BLOCKED per claim |
| Handoff | `templates/handoff.md` | no | `/workspaces/studiq/.dev/handoff-<id>.md` |

A subagent has fresh context. The template is self-contained on purpose. Do not
abbreviate it and do not add a summary of the conversation; add facts to the
packet instead.

### 3.3 Gate order (never reorder)

1. Every required reviewer says **APPROVE**. Zero blocking findings.
2. QA says **PASS** on every packet claim and both adjacent paths.
3. CI is green **at the current head**.
4. The local gates pass (see Step 4).

**One reviewer is the default.** Dispatch a second, independent reviewer only
when the change is `size/XL`, or touches a migration, RLS/authz,
Stripe/payments, AI quota/limits, a new API contract, or a security fix. Two
reviewers receive separate worktrees and must not read each other's artifact.
Every two-reviewer category is also forced report-only, so a two-reviewer PR ends
at `READY` and the operator merges it. A PR that the loop merges itself has one
reviewer.

A fix invalidates the review and the QA **of the old head**. Re-run both on the
new head. A one-line renumber of a migration that changes no content may skip QA;
say so explicitly.

External PRs (another author) never enter design or implementation. Dispatch a
reviewer (a second for `size/XL` or a sensitive surface: a migration, RLS/authz,
payments, AI limits, a new API contract or security); that reviewer dispatches
its own QA worker with its claim table (§3.0.3). Then post **one** consolidated
review **per PR**. The orchestrator **assembles** it from the reviewer artifacts
and **adds no finding of its own**. This is the only review it posts:

```bash
gh pr review <n> --approve --body-file <file>
gh pr review <n> --request-changes --body-file <file>
```

Never push to an external PR. Queue a green one only when the operator
explicitly asked to merge or queue it ("merge if green", "add to the merge
queue"); otherwise stop at `READY` and the author merges.

### 3.4 Fix rounds

- Round 1 fixer: the **fresh** fixer, never the implementer. The implementer is
  biased toward its own design.
- The fixer reads `/workspaces/studiq/.dev/track/<id>/findings-rN.md`, the brief
  you wrote from the review artifacts. Send the path, not the review text.
- Round 2 fixer allowed for a new, unrelated finding.
- Round 3: **stop**. Report `ESCALATE` with the two findings that keep
  reappearing. The operator decides. Do not ping-pong.
- A fixer that reports a finding as wrong must cite `file:line` and the test that
  proves it. "Not a real bug" without proof is not an answer.

### 3.5 Merge

Only in merge mode, only when all gates are green. The same body check runs
before a `READY` handoff, because the operator merges from there.

The reviewer has matched the body's closing keyword to the scope; confirm one is
there. Missing on our own PR: add it with `gh pr edit <pr> --body-file <file>` —
`Closes #<n>` when the packet is the whole issue, `Refs #<n>` when it is a slice.
An external author owns the body. In merge mode, merge it and then close the
issue with `gh issue close <n> --reason completed` when the packet is the whole
issue; a slice stays open.

```bash
bun run stack:check -- <pr>        # a stack: bottom first
bun run merge:queue run <pr>       # serialized; needs CLEAN + MERGEABLE
```

- Do not use `--admin`. Do not merge a draft. Do not merge over a red check.
- If the branch is `BEHIND`, the queue updates it; then re-run review and QA on
  the new head if the merge changed the tree.
- After merge: delete the branch, stop the worktree's environment
  (`bun run env:down --all --yes` inside it), remove the worktree with
  `scripts/spin <branch> --clean`, and write the close-out line.

In `no-merge` mode stop at `READY`: report the gate table, the head SHA, and the
exact merge command. Do not merge later without a new instruction.

## Step 4 — the gates

Run each gate on the head that ships. Report the command and the exit code, never
"looks fine".

| Gate | Command |
|---|---|
| Types + lint | `bun run lint:all` |
| Unit | `bun run test:unit` |
| Integration (when DB/API/auth changed) | `bun run test:integration` (needs the stack) |
| Static review rules | `bun run review:static -- --changed origin/main` |
| Changed-file linters | `bun run review:changed -- --ref origin/main` |
| Dead code | `bun run knip` |
| Duplication | `bun run dup:base` |
| PR size | `bun run pr:size` |
| Mutation proof | `bun run mutate -- --file … --find "…" --replace "…" --test … --name "…"` |
| CI | `gh pr checks <n>` at the head |

- A test that cannot fail is not a test. For every new assertion that guards the
  bug, demand one mutation proof: `KILLED`. `SURVIVED` sends it back to the fixer.
- If CI already ran a command on this head, read the result. Do not duplicate it.
- Report a pre-existing failure as pre-existing with the `origin/main` proof. Do
  not silence it.

## Step 5 — environment

- One worktree, one stack, one app port. Never start a second environment in a
  checkout. `env:ensure` refuses with exit 6 for good reason.
- Post-implementation QA: `bun run env:ensure --profile qa --no-seed` in the
  worktree under test. Then `bun run env:status --json`.
- Never run `next dev`, `env:dev`, `dev:web`, `supabase stop --all`, `pkill`, or
  `env:reset-db` on a stack you did not start.
- The shared QA stack (`:3010`, Supabase `:54421`, tiles `9221–9228`) belongs to
  the operator. Read it only when handed to you. Never mutate it.
- Observability is one stack per machine, owned by the primary checkout. If it is
  down, report `BLOCKED/env`. Do not start `docker compose` from a worktree.

## Step 6 — reporting

One line per transition. No narration, no restating a tool result.

```
dispatch  implementer  #1701  env feat-1701
done      implementer  #1701  9f2c1ad  PR #1712
dispatch  reviewer     #1712  head 9f2c1ad
verdict   reviewer     #1712  REQUEST CHANGES  2 blocking
dispatch  fixer        #1712  head 9f2c1ad  findings R1-1,R1-2
gate      #1712  lint ok · unit ok · static ok · knip ok · dup ok · size S
ready     #1712  review APPROVE · qa PASS · CI green
merged    #1712  squash 9f2c1ad  branch deleted
```

Then a table when the operator asks, or at the end of a multi-target run:

| target | stage | PR | review | QA | CI | next |
|---|---|---|---|---|---|---|

## Step 7 — do not idle on a PR

An open PR is not a stopping point. Nothing wakes you when CI finishes. After a
push or a PR creation, poll in the same turn in the background.

This loop waits for CI. It never merges by itself: CI is one gate. Merge only at
3.5, after every required approval and one QA pass on the same head. In
report-only mode, poll to green, report `READY`, and stop.

```bash
for i in $(seq 1 40); do
  merged=$(gh pr view <n> --json state --jq .state)
  [ "$merged" = "MERGED" ] && { echo merged; break; }
  bad=$(gh pr checks <n> --json state --jq '[.[]|select(.state!="SUCCESS" and .state!="SKIPPED")]|length' 2>/dev/null)
  [ "$bad" = "0" ] && { echo "CI green: run the gate order (3.3)"; break; }
  sleep 60
done
```

Start a long gate (integration, e2e, QA) in the background and come back to it in
the same turn. Stop only for a real blocker or an operator decision.

## Never

- Never edit product code, write a review finding of your own, or run a QA pass
  yourself. Dispatch. The external-PR review in 3.3 is the one exception: you
  assemble it from the reviewers' artifacts and add no finding.
- Never put two PRs in one subagent, and never dispatch a QA worker before its
  reviewer's claim table exists. One PR per reviewer, one PR per QA worker.
- Never send a correction back to the agent that implemented the thing. Fresh
  fixer. Fresh reviewer. A reviewer that wrote the code finds nothing.
- Never merge without the required approvals and one QA pass on the same head.
- Never trust a PR body or green CI as proof of behaviour.
- Never accept a skipped hook, a `test.skip`, or a SURVIVED mutation as green.
- Never touch another agent's worktree, artifact, stack or port.
- Never unassign, reassign, or "help" on a foreign-owned issue.
- Never take a harness or tooling change through a product track.
- Never report a gate as passed without its exit code.
