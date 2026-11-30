# #1610 — Plan changes through Checkout: design

**Status:** decided 2026-11-30, amount model signed off by the operator.
**Inputs:** four design lenses (billing correctness, perceived value, failure modes, code shape),
plus a test-mode probe against the sandbox Stripe account.

## The model

| Direction | Today                                                                                              | At renewal                                          |
| --------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Increase  | pay the **prorated difference for the days left** in Stripe Checkout, then the target plan applies | full target price on the **unchanged** renewal date |
| Decrease  | nothing is charged; the schedule applies the lower plan at `current_period_end`                    | full lower price                                    |
| Abandon   | nothing changes                                                                                    | —                                                   |

No credit balance, no refund on a decrease, no anchor reset.

## Why not reset the billing cycle (the operator's first sketch)

The sketch was: Plus 19.99 with 15 days left → Pro 39.99 is "10 zł off", i.e. 29.99 today,
next bill normal. That is exactly what a **period reset** previews (`billing_cycle_anchor: now`):

```
preview reset = 3999 − round((15/30) × 1999) = 2999
```

The probe (test clock, 15 days into a 30-day period, `proration_behavior: 'none'`) shows what
happens when that preview is applied:

| Variant              | Preview      | Invoices after the update   | Period                     |
| -------------------- | ------------ | --------------------------- | -------------------------- |
| Keep anchor, `none`  | 1000 (10.00) | **0**                       | unchanged: 30 Nov → 30 Dec |
| Reset anchor, `none` | 2999 (29.99) | **1 invoice, 3999, `paid`** | jumps to 15 Dec → 15 Jan   |

`proration_behavior: 'none'` suppresses the proration lines, not the new-period invoice.
Reset therefore charges the Checkout delta **and** a full new period: 29.99 + 39.99 = 69.98.
Reject it.

The keep-anchor form needs no "credit" feature at all: the remaining paid days are protected
because only the gap is charged. For Plus → Pro at 15/30 that is
`(3999 − 1999) × 15/30 = 1000`, and Stripe computes it from the live item's real period
(seconds, not 30-day months).

## Amount

- One source: `invoices.createPreview` with the target price and `proration_behavior:
'always_invoice'`, **without** `billing_cycle_anchor`. Never a day count, never `/30`:
  a 31-day month or February drifts by several percent.
- The Checkout line item carries exactly that `amount_due`, on the target plan's Product,
  `tax_behavior: 'inclusive'`, `mode: 'payment'`, `managed_payments`, `invoice_creation`.
- Below the currency minimum (PLN 2.00) there is nothing Checkout can collect. A positive
  amount below it applies with `create_prorations`, so the residual rides the next invoice
  (a cancellation before that invoice drops it). A credit balance covering the delta
  (`amountDue <= 0`) applies with `always_invoice`.

## Completion

Shared with the seat flow: verify the paid session, its metadata, the owner and the fence;
update the item price with `proration_behavior: 'none'` (**no anchor change**); release a
scheduled downgrade only **after** payment; then let the existing webhook apply the plan from
the new price. Record one `payments` row keyed by the session id.

Order: insert the payment row → verify the fence → release schedule → update price →
fenced local write → mark applied. A failure after the provider update must **not** refund
(the provider is at the target); it retries and heals through `customer.subscription.updated`.
A fence mismatch refunds idempotently and writes nothing.

## Downgrade

Unchanged: a subscription schedule at `current_period_end`, `proration_behavior: 'none'`,
no credit. The dialog and the billing page state the date. Abandoning an upgrade Checkout
must not touch the schedule or `pending_plan_key`.

## UI

- Upgrade dialog: current plan, target plan, **amount due today**, **next payment (amount +
  date)**; one numberless sentence that the rest of the period is already paid.
  Drop "effective from" on an increase (it is always today).
- Decrease dialog: current plan kept until the date, nothing charged today.
- Return lands on the billing page `?session_id=…`, reconciles, and names the result.
  `?checkout=canceled` says nothing was charged. Refunded and refund-failed states are
  explicit.

## Mock

The simulation makes the flow walkable without a provider subscription:

- `resolvePlanChange` reads the current plan from the same entitlement read the
  billing page uses (`/me/personal-plan` or `/me/plan`) instead of a
  `billing_subscriptions` row, and skips the customer and Price lookups. The
  owner authority, the plan family, the assignment rule and the direction
  agreement are the real ones.
- `previewChange` answers `max(0, target − current)` from the catalog monthly
  amounts: no proration, because there is no paid period to prorate.
- `changePlan` returns a `payment_required` Checkout URL for an increase. The
  form gains a `kind=plan_change` branch, and `MockStripeService` gains a
  `plan_change` event that applies the target and records the difference as one
  `payments` row keyed by the session id. Replaying the session re-applies the
  same plan; a session that names another purchase is `CONFLICT`.
- A decrease has no renewal boundary to schedule, so it applies now. The real
  path keeps the current plan to `current_period_end`; the dialog then states
  that date and the billing page names the plan kept until it. Both the dialog
  and the mock Checkout are labelled as a simulation.

## Tests that must be able to fail

1. No `subscriptions.update` runs before a paid session.
2. The update sends `proration_behavior: 'none'` and **no** `billing_cycle_anchor`.
3. Reconcile and webhook complete one session exactly once.
4. A fence mismatch refunds exactly once and writes nothing.
5. A local-write failure after a paid update does not refund.
6. A decrease creates a schedule, no invoice, no credit, and the dialog shows the date.
7. An abandoned Checkout keeps a scheduled downgrade.
8. `amountDue` in `0 < amountDue < 200` applies with `create_prorations` (the residual rides
   the next invoice), `amountDue <= 0` applies with `always_invoice`, and neither opens a
   sub-minimum session.

## PR split

The honest size is ~700 reviewable lines, over the 400 budget. Three stacked PRs:
A extraction of the delta machinery (~250, seat behaviour unchanged), B plan upgrade through
Checkout (~330), C mock parity, downgrade copy, QA and docs (~200). B and C land together.
