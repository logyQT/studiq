import { describe, expect, it, vi } from 'vitest';
import {
  invalidateAuthority,
  invalidateScopeContent,
  resetUserScopedCache,
} from '@/lib/query-cache';

function stub() {
  return { clear: vi.fn() };
}

type InvalidateFilters = { queryKey?: readonly unknown[]; refetchType?: string };

function authorityStub() {
  return { invalidateQueries: vi.fn<(filters?: InvalidateFilters) => Promise<void>>() };
}

function filtersOf(
  queryClient: ReturnType<typeof authorityStub>,
): (InvalidateFilters | undefined)[] {
  return queryClient.invalidateQueries.mock.calls.map(([filters]) => filters);
}

describe('invalidateAuthority', () => {
  // The payloads resolve from the same layers (org plan, role profile, seat,
  // personal plan, overrides, flags), so dropping some of them leaves the rest
  // quoting the pre-change answer (ADR-0015 §7.1, §13 batch 7).
  it('invalidates the seven authority prefixes in order', () => {
    const queryClient = authorityStub();

    invalidateAuthority(queryClient);

    expect(filtersOf(queryClient).map((filters) => filters?.queryKey)).toEqual([
      ['permissions'],
      ['entitlements'],
      ['me', 'usage'],
      ['me', 'plan'],
      ['me', 'personal-plan'],
      ['ai'],
      ['question-reports'],
    ]);
  });

  it('marks the org-partitioned entries stale without refetching on an org switch', () => {
    const queryClient = authorityStub();

    invalidateAuthority(queryClient, { refetchPartitioned: false });

    const calls = filtersOf(queryClient);
    expect(calls.slice(0, 3)).toEqual([
      { queryKey: ['permissions'], refetchType: 'none' },
      { queryKey: ['entitlements'], refetchType: 'none' },
      { queryKey: ['me', 'usage'], refetchType: 'none' },
    ]);
    // The single-entry keys are not org-partitioned, so they pass no type and
    // keep the default `'active'` refetch (R45 only concerns the switch).
    expect(calls.slice(3).map((filters) => filters?.refetchType)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('refetches the three org-partitioned entries when the key did not change', () => {
    const queryClient = authorityStub();

    invalidateAuthority(queryClient);

    const [permissions, entitlements, usage] = filtersOf(queryClient);
    expect(permissions?.refetchType).toBe('active');
    expect(entitlements?.refetchType).toBe('active');
    expect(usage?.refetchType).toBe('active');
  });
});

describe('invalidateScopeContent', () => {
  // `useApiQuery` defaults to `staleTime: Infinity`, so an unpartitioned
  // aggregate left fresh is served under the new scope (#1710). The switch
  // navigates; a refetch here would write the new scope's data under a key the
  // outgoing screen still observes.
  it('marks every scope-wide content prefix stale without refetching', () => {
    const queryClient = authorityStub();

    invalidateScopeContent(queryClient);

    expect(filtersOf(queryClient)).toEqual([
      { queryKey: ['flashcards'], refetchType: 'none' },
      { queryKey: ['topics'], refetchType: 'none' },
      { queryKey: ['questions'], refetchType: 'none' },
      { queryKey: ['groups'], refetchType: 'none' },
      { queryKey: ['teacher-assignments'], refetchType: 'none' },
      { queryKey: ['student-assignments'], refetchType: 'none' },
      { queryKey: ['teacher-quizzes'], refetchType: 'none' },
      { queryKey: ['quiz', 'attempts'], refetchType: 'none' },
      { queryKey: ['stats', 'student'], refetchType: 'none' },
      { queryKey: ['search'], refetchType: 'none' },
    ]);
  });
});

describe('resetUserScopedCache', () => {
  it('does not clear on the first resolution (no identity yet)', () => {
    const queryClient = stub();
    expect(resetUserScopedCache(queryClient, undefined, 'u1')).toBe(false);
    expect(resetUserScopedCache(queryClient, undefined, null)).toBe(false);
    expect(queryClient.clear).not.toHaveBeenCalled();
  });

  it('keeps the cache for the same identity', () => {
    const queryClient = stub();
    expect(resetUserScopedCache(queryClient, 'u1', 'u1')).toBe(false);
    expect(resetUserScopedCache(queryClient, null, null)).toBe(false);
    expect(queryClient.clear).not.toHaveBeenCalled();
  });

  it.each([
    ['login', null, 'u1'],
    ['logout', 'u1', null],
    ['account switch', 'u1', 'u2'],
  ])('clears on %s', (_label, previous, next) => {
    const queryClient = stub();
    expect(resetUserScopedCache(queryClient, previous, next)).toBe(true);
    expect(queryClient.clear).toHaveBeenCalledTimes(1);
  });
});
