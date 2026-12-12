/**
 * The one first-org auto-selection a page session may attempt, shared by every
 * `useOrgs` instance.
 *
 * `useOrgs` has 43 call sites and each mounted instance runs the auto-select
 * effect as soon as `['orgs']` resolves. A per-instance latch let every instance
 * post `POST /api/v1/me/orgs/switch` in the same tick, and the cookie/query race
 * retried them: a cold `/app` load posted about 20 times (#1850). The latch
 * therefore lives here, in module scope, keyed by the user id.
 *
 * The status is read through `useSyncExternalStore` for the same reason: a
 * failed switch must reach the gate that offers the retry, in whichever of the
 * instances renders that gate.
 */

export type AutoSelectStatus = 'idle' | 'in-flight' | 'settled' | 'superseded' | 'failed';

interface AutoSelectState {
  userId: string | null;
  status: AutoSelectStatus;
}

/**
 * How long the first-org switch may stay unanswered before it counts as failed (#1858).
 * `fetch` has no timeout of its own, so a connection that accepts and holds would leave
 * the record `in-flight` for ever and the gate on a skeleton with no retry.
 */
export const AUTO_SELECT_TIMEOUT_MS = 15_000;

let state: AutoSelectState = { userId: null, status: 'idle' };
const listeners = new Set<() => void>();

/** The request of the attempt in flight, and the timer that gives up on it. */
let flight: { controller: AbortController; timer: ReturnType<typeof setTimeout> } | null = null;

/** Stop watching the attempt; `abort` also cancels its request. */
function endFlight(abort: boolean): void {
  if (!flight) return;
  clearTimeout(flight.timer);
  if (abort) flight.controller.abort();
  flight = null;
}

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeAutoSelect(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The status for `userId`; another user's record reads as `idle`. */
export function readAutoSelectStatus(userId: string | null): AutoSelectStatus {
  return state.userId === userId ? state.status : 'idle';
}

/**
 * Point the record at the signed-in user. Logout (`null`) and a user change both
 * reset it, while the same user keeps what its attempt reached: an instance that
 * mounts later must not re-arm a switch that is already in flight or done.
 *
 * The same-user early return is safe only because the app's logout is a hard
 * reload (`user-menu-content.tsx`), which destroys this module state. A
 * same-user re-login inside one document would inherit the earlier `settled`
 * record (#1849).
 */
export function syncAutoSelectUser(userId: string | null): void {
  if (state.userId === userId) return;
  endFlight(true);
  state = { userId, status: 'idle' };
  emit();
}

/**
 * Claim the attempt for `userId`. Exactly one caller wins until the attempt
 * settles, fails, or the record is reset — a rendering snapshot cannot see a
 * sibling's claim, so the claim itself is the single flight.
 */
export function claimAutoSelect(userId: string): boolean {
  if (state.userId !== userId) {
    endFlight(true);
    state = { userId, status: 'idle' };
  }
  if (state.status !== 'idle') return false;
  state = { userId, status: 'in-flight' };
  const controller = new AbortController();
  // A silent connection is a failure like any other: the record reaches `failed`, which
  // is the state the gate's retry reads. The abort frees the flight; it opens no second one.
  const timer = setTimeout(() => {
    controller.abort();
    failAutoSelect(userId);
  }, AUTO_SELECT_TIMEOUT_MS);
  flight = { controller, timer };
  emit();
  return true;
}

/** The signal that cancels the attempt `userId` just claimed, or `undefined` if none is in flight. */
export function autoSelectSignal(userId: string): AbortSignal | undefined {
  return state.userId === userId && state.status === 'in-flight'
    ? flight?.controller.signal
    : undefined;
}

/**
 * An explicit choice starts while the auto-selection is still out (#1852). The choice wins:
 * the attempt's request is cancelled so its answer cannot write the cookie or the cache
 * after the choice.
 *
 * The record becomes `superseded`, not `settled`: the scope is still `unset`, so a `settled`
 * record would satisfy `shouldRearmSettledAutoSelect` and the effect would post the
 * first-org switch again while the explicit choice is in flight (#1902, finding 1). No
 * effect re-arms `superseded`; only the choice's own outcome moves it on.
 *
 * An `idle` record is superseded too. The choice and the effect race for the same `unset`
 * scope, and a cold load can reach the choice before `/orgs` resolves; starting from `idle`
 * would let the effect claim afterwards and post the first org on top of the choice.
 */
export function supersedeAutoSelect(userId: string): void {
  if (state.userId !== userId) return;
  if (state.status === 'in-flight') endFlight(true);
  else if (state.status !== 'idle') return;
  state = { userId, status: 'superseded' };
  emit();
}

/**
 * Record the caller's own choice as made. `supersedeAutoSelect` leaves the record
 * `superseded`, which nothing re-arms; once the server confirms the choice the record
 * must claim a successful selection again, so a later `unset` scope re-arms it
 * (#1849, M1).
 *
 * Only the explicit switch's success calls this. The cancelled attempt's own late answer
 * reaches `settleAutoSelect`, whose `in-flight` guard keeps a `superseded` record dropped.
 */
export function settleChosenAutoSelect(userId: string): void {
  if (state.userId !== userId) return;
  // `supersedeAutoSelect` already ended the flight, so there is none to clear.
  state = { userId, status: 'settled' };
  emit();
}

/**
 * The explicit choice failed after it cancelled the attempt in flight. Reopen the record
 * so the first-org selection runs again: without a scope the gate has nothing to show,
 * and a `superseded` record would leave it waiting on a flight nothing starts. A failure
 * of the auto-selection itself has its own retry (`retryAutoSelect`) and is not reopened
 * here (#1902, finding 1).
 */
export function rearmSupersededAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status !== 'superseded') return;
  state = { userId, status: 'idle' };
  emit();
}

export function settleAutoSelect(userId: string): void {
  // Only a flight can settle. A record reset by an explicit choice (or moved to
  // another user) has no attempt to record, so the late answer is dropped and
  // the caller's choice stands (#1849, L1).
  if (state.userId !== userId || state.status !== 'in-flight') return;
  endFlight(false);
  state = { userId, status: 'settled' };
  emit();
}

export function failAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status !== 'in-flight') return;
  endFlight(true);
  state = { userId, status: 'failed' };
  emit();
}

/** Re-arm a failed attempt. Only a failure is retryable; in-flight is not. */
export function retryAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status !== 'failed') return;
  state = { userId, status: 'idle' };
  emit();
}

/**
 * Re-arm a settled record when the server no longer honours its choice (#1849,
 * M1). A settled record claims the switch succeeded, and a success sets the
 * scope to `org` synchronously, so a live `unset` scope with a membership left
 * means the caller lost the active org — the selection must run again or the
 * gate waits on a flight nothing will start.
 *
 * Only `settled` re-arms: `in-flight` already owns a request, and `failed` has
 * its own retry. The caller checks the scope shape; this refuses any other
 * status.
 */
export function rearmSettledAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status !== 'settled') return;
  state = { userId, status: 'idle' };
  emit();
}

/**
 * Re-arm for an explicit user choice: a chosen personal scope, or any chosen
 * destination that proves the record no longer describes the server. The choice
 * wins even over an attempt in flight (#1849, L1) — the attempt's late answer
 * is then discarded by the `in-flight` guard in `settleAutoSelect` and
 * `failAutoSelect`.
 */
export function resetAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status === 'idle') return;
  endFlight(true);
  state = { userId, status: 'idle' };
  emit();
}
