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

export type AutoSelectStatus = 'idle' | 'in-flight' | 'settled' | 'failed';

interface AutoSelectState {
  userId: string | null;
  status: AutoSelectStatus;
}

let state: AutoSelectState = { userId: null, status: 'idle' };
const listeners = new Set<() => void>();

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
  state = { userId, status: 'idle' };
  emit();
}

/**
 * Claim the attempt for `userId`. Exactly one caller wins until the attempt
 * settles, fails, or the record is reset — a rendering snapshot cannot see a
 * sibling's claim, so the claim itself is the single flight.
 */
export function claimAutoSelect(userId: string): boolean {
  if (state.userId !== userId) state = { userId, status: 'idle' };
  if (state.status !== 'idle') return false;
  state = { userId, status: 'in-flight' };
  emit();
  return true;
}

export function settleAutoSelect(userId: string): void {
  // Only a flight can settle. A record reset by an explicit choice (or moved to
  // another user) has no attempt to record, so the late answer is dropped and
  // the caller's choice stands (#1849, L1).
  if (state.userId !== userId || state.status !== 'in-flight') return;
  state = { userId, status: 'settled' };
  emit();
}

export function failAutoSelect(userId: string): void {
  if (state.userId !== userId || state.status !== 'in-flight') return;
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
  state = { userId, status: 'idle' };
  emit();
}
