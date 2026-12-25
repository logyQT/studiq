import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shouldRearmSettledAutoSelect } from '@/lib/dashboard-home';
import { AUTO_SELECT_TIMEOUT_MS, createAutoSelect } from '@/lib/org-auto-select';

// #1850: every mounted `useOrgs` instance kept its own `hasAutoSelected` latch,
// so all 43 call sites posted the same first-org switch on a cold load. The
// single flight now lives in one record, keyed by the user. These tests play the
// part of several mounted instances: each `claimAutoSelect` call is one instance
// whose effect just ran.

const USER = 'user-1';

const onChange = vi.fn();
const {
  autoSelectSignal,
  claimAutoSelect,
  failAutoSelect,
  readAutoSelectStatus,
  rearmSettledAutoSelect,
  rearmSupersededAutoSelect,
  resetAutoSelect,
  retryAutoSelect,
  settleAutoSelect,
  settleChosenAutoSelect,
  supersedeAutoSelect,
  syncAutoSelectUser,
} = createAutoSelect(onChange);

beforeEach(() => {
  syncAutoSelectUser(null);
  onChange.mockClear();
});

describe('one auto-selection for every mounted instance (#1850)', () => {
  it('lets one instance post the switch and refuses the others', () => {
    const claims = ['first', 'second', 'third'].map(() => claimAutoSelect(USER));

    expect(claims).toEqual([true, false, false]);
  });

  it('keeps a late instance from re-arming an attempt that is in flight', () => {
    expect(claimAutoSelect(USER)).toBe(true);

    // Instance 20 mounts after the first one claimed the attempt: its mount
    // effect re-points the record at the same user, which must be a no-op.
    syncAutoSelectUser(USER);

    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('does not re-arm when the auto-select effect runs again', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    // A dependency change re-runs the effect in every instance.
    expect(claimAutoSelect(USER)).toBe(false);
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('reports the settled attempt until the record is reset', () => {
    claimAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('in-flight');

    settleAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('settled');
  });
});

describe('the shared record resets where a new attempt is due', () => {
  it('re-arms a failed attempt for the retry, and the retry posts once', () => {
    claimAutoSelect(USER);
    failAutoSelect(USER);

    expect(readAutoSelectStatus(USER)).toBe('failed');
    // The failed attempt stays closed: the gate reads the retry, not a refetch.
    expect(claimAutoSelect(USER)).toBe(false);

    retryAutoSelect(USER);
    expect(claimAutoSelect(USER)).toBe(true);
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('resets on logout, so the next session selects an org again', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    syncAutoSelectUser(null);

    expect(readAutoSelectStatus(USER)).toBe('idle');
    syncAutoSelectUser(USER);
    expect(claimAutoSelect(USER)).toBe(true);
  });

  it('keys the record on the user, so a second account selects its own org', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    syncAutoSelectUser('user-2');

    expect(readAutoSelectStatus(USER)).toBe('idle');
    expect(claimAutoSelect('user-2')).toBe(true);
  });

  it('re-arms after the caller chooses the personal scope', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    resetAutoSelect(USER);

    expect(claimAutoSelect(USER)).toBe(true);
  });

  it('lets an explicit choice win over an attempt still in flight (#1849, L1)', () => {
    claimAutoSelect(USER);

    resetAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('idle');

    // The attempt's answer arrives after the choice: it has no flight to
    // record, so neither a success nor a failure may overwrite the choice.
    settleAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('idle');

    claimAutoSelect(USER);
    resetAutoSelect(USER);
    failAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('idle');
  });

  it('re-arms a settled record when the server drops the scope to unset (#1849, M1)', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    // The caller was removed from the active org: `/me/orgs` now reports the
    // remaining membership with the scope `unset`.
    const live = {
      activeScope: 'unset' as const,
      orgsCount: 1,
      activeOrgId: null,
      orgsLoading: false,
      record: readAutoSelectStatus(USER),
    };
    expect(shouldRearmSettledAutoSelect(live)).toBe(true);

    rearmSettledAutoSelect(USER);
    expect(claimAutoSelect(USER)).toBe(true);
    expect(claimAutoSelect(USER)).toBe(false);

    // No membership is the onboarding state, not a lost choice.
    expect(shouldRearmSettledAutoSelect({ ...live, orgsCount: 0 })).toBe(false);
  });

  it('does not re-arm a record that is not settled', () => {
    claimAutoSelect(USER);
    rearmSettledAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('in-flight');

    resetAutoSelect(USER);
    claimAutoSelect(USER);
    failAutoSelect(USER);
    rearmSettledAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('failed');
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('ignores a settle or a failure that belongs to another user', () => {
    claimAutoSelect(USER);

    failAutoSelect('user-2');
    settleAutoSelect('user-2');

    expect(readAutoSelectStatus(USER)).toBe('in-flight');
  });
});

describe('a switch that never answers fails into the retry (#1858)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails the record and cancels the request once the deadline passes', () => {
    claimAutoSelect(USER);
    const signal = autoSelectSignal(USER);

    vi.advanceTimersByTime(AUTO_SELECT_TIMEOUT_MS - 1);
    expect(readAutoSelectStatus(USER)).toBe('in-flight');
    expect(signal?.aborted).toBe(false);

    vi.advanceTimersByTime(1);
    expect(readAutoSelectStatus(USER)).toBe('failed');
    expect(signal?.aborted).toBe(true);
  });

  it('retries once: the retry claims a new flight and the old one cannot fail it', () => {
    claimAutoSelect(USER);
    vi.advanceTimersByTime(AUTO_SELECT_TIMEOUT_MS);
    retryAutoSelect(USER);

    expect([claimAutoSelect(USER), claimAutoSelect(USER)]).toEqual([true, false]);
    vi.advanceTimersByTime(AUTO_SELECT_TIMEOUT_MS - 1);
    expect(readAutoSelectStatus(USER)).toBe('in-flight');
  });

  it('does not time out an attempt that already answered', () => {
    claimAutoSelect(USER);
    const signal = autoSelectSignal(USER);
    settleAutoSelect(USER);

    // The claimed request keeps its controller for the deadline's whole window:
    // dropping `endFlight(false)` from the settle would let that timer abort a
    // request that already answered (SURVIVED proof, nit 3).
    vi.advanceTimersByTime(AUTO_SELECT_TIMEOUT_MS * 2);
    expect(signal?.aborted).toBe(false);
    expect(readAutoSelectStatus(USER)).toBe('settled');
  });

  it('hands a signal only to the attempt in flight', () => {
    expect(autoSelectSignal(USER)).toBeUndefined();
    claimAutoSelect(USER);
    expect(autoSelectSignal(USER)).toBeDefined();
    settleAutoSelect(USER);
    expect(autoSelectSignal(USER)).toBeUndefined();
  });

  it('keeps the signal of one user away from another', () => {
    claimAutoSelect(USER);

    expect(autoSelectSignal('user-2')).toBeUndefined();
  });

  it('cancels the request when a failure ends the attempt, but not when the answer settles it', () => {
    claimAutoSelect(USER);
    const failed = autoSelectSignal(USER);
    failAutoSelect(USER);
    expect(failed?.aborted).toBe(true);

    retryAutoSelect(USER);
    claimAutoSelect(USER);
    const answered = autoSelectSignal(USER);
    settleAutoSelect(USER);
    expect(answered?.aborted).toBe(false);
  });

  it('cancels the request of the previous user when the record moves to another user', () => {
    claimAutoSelect(USER);
    const first = autoSelectSignal(USER);
    syncAutoSelectUser('user-2');
    expect(first?.aborted).toBe(true);

    claimAutoSelect('user-2');
    const second = autoSelectSignal('user-2');
    claimAutoSelect('user-3');
    expect(second?.aborted).toBe(true);
    expect(readAutoSelectStatus('user-2')).toBe('idle');
  });
});

describe('an explicit choice cancels the attempt in flight (#1852)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('aborts the request and marks the record superseded', () => {
    claimAutoSelect(USER);
    const signal = autoSelectSignal(USER);

    supersedeAutoSelect(USER);

    expect(signal?.aborted).toBe(true);
    expect(readAutoSelectStatus(USER)).toBe('superseded');
    // The late answer of the cancelled attempt has no flight left to record.
    failAutoSelect(USER);
    settleAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('superseded');
    // And the deadline of the cancelled attempt never fires.
    vi.advanceTimersByTime(AUTO_SELECT_TIMEOUT_MS);
    expect(readAutoSelectStatus(USER)).toBe('superseded');
  });

  it('does not re-arm while the choice is in flight (#1902, finding 1)', () => {
    claimAutoSelect(USER);
    supersedeAutoSelect(USER);

    // The choice cancels the attempt but the scope stays `unset` until the
    // server answers. A `settled` record here would re-arm, and the effect
    // would post the first org while the explicit choice is still out.
    const live = {
      activeScope: 'unset' as const,
      orgsCount: 2,
      activeOrgId: null,
      orgsLoading: false,
      record: readAutoSelectStatus(USER),
    };
    expect(shouldRearmSettledAutoSelect(live)).toBe(false);
    rearmSettledAutoSelect(USER);
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('settles a superseded record once the explicit choice succeeds (#1849, M1)', () => {
    claimAutoSelect(USER);
    supersedeAutoSelect(USER);

    settleChosenAutoSelect(USER);

    expect(readAutoSelectStatus(USER)).toBe('settled');
    // A later `unset` scope is the lost-choice case, so it re-arms again.
    expect(
      shouldRearmSettledAutoSelect({
        activeScope: 'unset',
        orgsCount: 2,
        activeOrgId: null,
        orgsLoading: false,
        record: readAutoSelectStatus(USER),
      }),
    ).toBe(true);
  });

  it('does not settle a record that belongs to another user', () => {
    claimAutoSelect(USER);
    supersedeAutoSelect(USER);

    settleChosenAutoSelect('user-2');

    expect(readAutoSelectStatus(USER)).toBe('superseded');
  });

  it('reopens the cancelled attempt when the explicit choice fails', () => {
    claimAutoSelect(USER);
    supersedeAutoSelect(USER);

    rearmSupersededAutoSelect(USER);

    expect(readAutoSelectStatus(USER)).toBe('idle');
    expect(claimAutoSelect(USER)).toBe(true);
  });

  it('reopens only a superseded record', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);
    rearmSupersededAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('settled');

    resetAutoSelect(USER);
    claimAutoSelect(USER);
    failAutoSelect(USER);
    rearmSupersededAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('failed');
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('keeps an idle record from claiming while the choice is in flight', () => {
    // A cold load can reach the explicit choice before `/orgs` resolves, so the
    // selection has not claimed yet. The choice still owns the `unset` scope.
    syncAutoSelectUser(USER);
    supersedeAutoSelect(USER);

    expect(readAutoSelectStatus(USER)).toBe('superseded');
    expect(claimAutoSelect(USER)).toBe(false);
  });

  it('leaves a settled or failed record alone', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);
    supersedeAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('settled');

    syncAutoSelectUser(null);
    claimAutoSelect(USER);
    failAutoSelect(USER);
    supersedeAutoSelect(USER);
    expect(readAutoSelectStatus(USER)).toBe('failed');

    syncAutoSelectUser(null);
    claimAutoSelect(USER);
    supersedeAutoSelect('user-2');
    expect(readAutoSelectStatus(USER)).toBe('in-flight');
  });

  it('cancels the request when the choice resets the record', () => {
    claimAutoSelect(USER);
    const signal = autoSelectSignal(USER);

    resetAutoSelect(USER);

    expect(signal?.aborted).toBe(true);
  });
});

describe('the record drives the render', () => {
  it('does not retry the failure of another user', () => {
    claimAutoSelect(USER);
    failAutoSelect(USER);

    retryAutoSelect('user-2');

    expect(readAutoSelectStatus(USER)).toBe('failed');
  });

  it('ignores a reset for another user, and reports nothing for an idle record', () => {
    claimAutoSelect(USER);
    resetAutoSelect('user-2');
    expect(readAutoSelectStatus(USER)).toBe('in-flight');

    resetAutoSelect(USER);
    onChange.mockClear();
    resetAutoSelect(USER);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports every transition to its owner', () => {
    claimAutoSelect(USER);
    settleAutoSelect(USER);

    expect(onChange.mock.calls).toEqual([
      [{ userId: USER, status: 'in-flight' }],
      [{ userId: USER, status: 'settled' }],
    ]);
  });

  it('keeps one record per owner', () => {
    claimAutoSelect(USER);

    expect(createAutoSelect().readAutoSelectStatus(USER)).toBe('idle');
  });
});

describe('the hook runs the selection through the shared record (#1850)', () => {
  const hook = readFileSync('apps/web/src/hooks/use-orgs.ts', 'utf8');

  it('claims the attempt instead of keeping a latch per instance', () => {
    expect(hook).toContain('claimAutoSelect(userId)');
    expect(hook).not.toContain('hasAutoSelected');
  });

  it('reads the status from the record, so a failure reaches every instance', () => {
    expect(hook).toContain("record.userId === userId ? record.status : 'idle'");
    expect(hook).toContain("autoSelectError: autoSelectStatus === 'failed'");
  });

  it('reopens a settled record when the live scope falls back to unset (#1849, M1)', () => {
    expect(hook).toContain('shouldRearmSettledAutoSelect({');
    expect(hook).toContain('record: autoSelectStatus,');
    expect(hook).toContain('rearmSettledAutoSelect(userId);');
  });

  it('gives the auto-selection a cancellable request and lets an explicit choice cancel it (#1858, #1852)', () => {
    expect(hook).toContain('signal: autoSelectSignal(userId)');
    expect(hook).toContain('{ signal: variables.signal }');
    // Every explicit entry point cancels the attempt before it posts. At least
    // two, not exactly two: another caller is legitimate (#1902, nit 4).
    expect(hook.match(/supersedeAutoSelect\(userId\);/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });

  it('reopens a cancelled selection when the explicit choice fails (#1902, finding 1)', () => {
    expect(hook).toContain('rearmSupersededAutoSelect(userId)');
    expect(hook).toContain('settleChosenAutoSelect(userId)');
  });
});
