import type { QueryClient, QueryKey } from '@tanstack/react-query';
import {
  aiKeys,
  assignmentKeys,
  entitlementKeys,
  flashcardKeys,
  groupKeys,
  permissionKeys,
  questionKeys,
  questionReportKeys,
  quizAttemptKeys,
  quizKeys,
  searchKeys,
  studentAssignmentKeys,
  studentStatsKeys,
  topicKeys,
  usageKeys,
} from '@/lib/query-keys';

/**
 * The one place the derived authority caches are dropped (ADR-0015 §7.1, §13
 * batch 7). Every event that can change what the server grants — an org switch,
 * a role save/delete, a seat assignment/release, a checkout or plan change —
 * must go through this, because the three org-partitioned entries
 * (`['permissions']`, `['entitlements']`, `['me', 'usage']`), the plan, the AI
 * budget and the report inbox all resolve from the same layers (org plan, role
 * profile, seat, personal plan, overrides, flags) and a partial invalidation
 * leaves one of them telling the caller the previous answer.
 *
 * `refetchPartitioned: false` is for the org switch. `['permissions']`,
 * `['entitlements']` and `['me', 'usage']` are partitioned by org, and a
 * mutation from one event (role save, seat, checkout) must refetch the active
 * entry immediately. On a switch it must not: at that moment the observed entry
 * is still the *outgoing* org's key while the cookie already names the new org,
 * so a refetch would write the new org's payload under the old org's key and
 * that poisoned entry would read as fresh on the next switch back. Marking the
 * three entries stale without a refetch is enough — the key change is what
 * fetches, and a later visit to the old org refetches it because it is stale
 * (ADR-0015 §7.1; design §3.4).
 */
export function invalidateAuthority(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  { refetchPartitioned = true }: { refetchPartitioned?: boolean } = {},
): void {
  const partitionedRefetch = refetchPartitioned ? 'active' : 'none';
  void queryClient.invalidateQueries({
    queryKey: permissionKeys.all,
    refetchType: partitionedRefetch,
  });
  void queryClient.invalidateQueries({
    queryKey: entitlementKeys.all,
    refetchType: partitionedRefetch,
  });
  void queryClient.invalidateQueries({
    queryKey: usageKeys.all,
    refetchType: partitionedRefetch,
  });
  // Single-entry, org-independent keys: the same entry is overwritten with the
  // new org's answer, so a refetch is always correct (and required). Both plan
  // reads are dropped: `/me/plan` badges an organization ladder, and
  // `/me/personal-plan` badges the individual one and a checkout.
  void queryClient.invalidateQueries({ queryKey: ['me', 'plan'] });
  void queryClient.invalidateQueries({ queryKey: ['me', 'personal-plan'] });
  void queryClient.invalidateQueries({ queryKey: aiKeys.all });
  void queryClient.invalidateQueries({ queryKey: questionReportKeys.all });
}

/**
 * Marks the scope-sensitive content caches stale on an org/personal switch.
 *
 * A scope-wide list already carries the active org (or the literal `personal`)
 * in its key, so a switch changes the segment and the old entry is never read.
 * The unpartitioned aggregates are different: `useApiQuery` defaults to
 * `staleTime: Infinity`, so an entry left fresh is served under the new scope,
 * which is #1710's stale read. Mark stale, never refetch: a refetch now would
 * write the new scope's data under a key the outgoing screen still observes.
 * The user-initiated switch navigates, so the next mount fetches.
 */
export function invalidateScopeContent(queryClient: Pick<QueryClient, 'invalidateQueries'>): void {
  for (const queryKey of [
    flashcardKeys.all,
    topicKeys.all,
    questionKeys.all,
    groupKeys.all,
    assignmentKeys.all,
    studentAssignmentKeys.all,
    quizKeys.all,
    quizAttemptKeys.all,
    studentStatsKeys.all,
    searchKeys.all,
  ])
    void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
}

/**
 * Invalidates what a write, successful or not, may have changed under `queryKey`.
 *
 * Invalidation restarts an in-flight fetch only when the query already has data. A first
 * load is joined instead: its request may have read the rows before the write, and its
 * answer then clears the invalidation, which under `staleTime: Infinity` keeps the old
 * list until something else invalidates it (#699). So first loads are cancelled here.
 *
 * A cancelled `fetchQuery` with no data rejects. Do not pass a key that one is awaiting.
 */
export async function invalidateAfterWrite(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  await queryClient.cancelQueries({ queryKey, predicate: (q) => q.state.data === undefined });
  await queryClient.invalidateQueries({ queryKey });
}

/**
 * Every cached entry is user/org scoped, so an identity change must drop the
 * whole cache: otherwise the anonymous phase's entries (including 401s from
 * `/api/v1/me/entitlements`) stay valid cache hits for the next identity (#458).
 *
 * The first resolution (`undefined` → id|null) must NOT clear — that is a
 * normal page load, not an identity change.
 *
 * @returns `true` when the cache was cleared.
 */
export function resetUserScopedCache(
  queryClient: Pick<QueryClient, 'clear'>,
  previousUserId: string | null | undefined,
  nextUserId: string | null,
): boolean {
  if (previousUserId === undefined || previousUserId === nextUserId) return false;
  queryClient.clear();
  return true;
}
