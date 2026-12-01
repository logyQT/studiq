# Target packet — {{ID}}

Written by the orchestrator. Every subagent reads this file first. It is the
single source of truth for scope. The role prompt adds only the role's method and
output contract.

## Identity

- Repo: `logyQT/studiq`
- Target: {{issue or PR}}
- Kind: {{issue | PR | issue+slice}}
- Title: {{title}}
- Base: `origin/main` at {{base sha}}
- Branch: {{branch}}
- Worktree: {{absolute path}}
- Head under review: {{sha}} ({{commit subject}})
- PR: {{#n | none}}
- Author of the change: {{login}}
- Round: {{N}}
- Artifacts: /workspaces/studiq/.dev/track/{{ID}}/ (primary checkout)

## Intent

{{One short paragraph: the defect or feature, the root cause if known, the
outcome the operator wants.}}

## Acceptance criteria

Testable claims. Each one names an observable result.

1. {{claim}}
2. {{claim}}
3. {{claim}}

## Scope

In scope:

- {{file / area / endpoint}}

Out of scope:

- {{file / area / feature}}

## Environment

- Profile: {{qa | web}}
- App URL: {{url}}
- `APP_ENV`: {{qa | development}}
- `PAYMENT_DRIVER`: {{mock | stripe}}
- Stack: this worktree's own stack. Do not start, stop or reset another one.
- Seed: {{command, or none}}

## Gates that must pass on the shipping head

- [ ] `bun run lint:all`
- [ ] `bun run test:unit`
- [ ] {{integration command, if DB/API/auth changed}}
- [ ] `bun run review:static -- --changed origin/main`
- [ ] `bun run review:changed -- --ref origin/main`
- [ ] `bun run knip`
- [ ] `bun run dup:base`
- [ ] Mutation proof for each new guard: {{source line → test name}}
- [ ] CI green at the head

## Prior artifacts

- Design: {{path | none}}
- Implementation note: {{path | none}}
- Review 1: {{path | none}}
- Review 2: {{path | none}}
- QA: {{path | none}}
- Operator brief: {{path | none}}

## Known risks

- {{risk and how to check it}}

## Open decisions

- {{question the operator must settle | none}}

## Merge mode

{{merge | report-only}} — {{reason}}
