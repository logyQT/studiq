'use client';

import type { ActiveScope } from '@studiq/authz';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { apiPost } from '@/lib/api';
import {
  type DashboardArea,
  resolveDashboardArea,
  shouldAutoSelectFirstOrg,
  shouldRearmSettledAutoSelect,
} from '@/lib/dashboard-home';
import { resolveNeedsOnboarding } from '@/lib/onboarding';
import { type AutoSelectState, createAutoSelect } from '@/lib/org-auto-select';
import {
  fetchOrgs,
  type OrgsPayload,
  type SwitchOrgAnswer,
  switchScope,
  withActiveOrg,
} from '@/lib/orgs';
import { fetchPermissions } from '@/lib/permissions';
import { invalidateAuthority, invalidateScopeContent } from '@/lib/query-cache';
import { permissionKeys } from '@/lib/query-keys';

type SwitchOrgVariables = ({ orgId: string } | { scope: 'personal' }) & {
  /** Explicit user-initiated switch → land on the new scope's shell. */
  navigate?: boolean;
  /** Cancels the request: the first-org selection gives up on a silent connection (#1858). */
  signal?: AbortSignal;
};

/**
 * The state behind `useOrgs`. Only `OrgsProvider` runs it, so one query, one
 * switch mutation and one first-org record serve every call site (#1859).
 */
export function useOrgsState() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const userId = user?.id ?? null;
  // The first-org selection is one action per user (#1850). The record reports
  // each transition here, and another user's record reads as `idle`.
  const [record, setRecord] = useState<AutoSelectState>({ userId: null, status: 'idle' });
  const [autoSelect] = useState(() => createAutoSelect(setRecord));
  const {
    autoSelectSignal,
    claimAutoSelect,
    failAutoSelect,
    rearmSettledAutoSelect,
    rearmSupersededAutoSelect,
    resetAutoSelect,
    retryAutoSelect: rearmAutoSelect,
    settleAutoSelect,
    settleChosenAutoSelect,
    supersedeAutoSelect,
    syncAutoSelectUser,
  } = autoSelect;
  const autoSelectStatus = record.userId === userId ? record.status : 'idle';

  const { data, isLoading, isPending, isFetching, isError, refetch } = useQuery<OrgsPayload>({
    queryKey: ['orgs'],
    queryFn: fetchOrgs,
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
  });

  const orgs = data?.orgs ?? [];
  const activeScope: ActiveScope = data?.activeScope ?? 'unset';

  const switchOrgMutation = useMutation({
    mutationFn: async (variables: SwitchOrgVariables) =>
      apiPost<SwitchOrgAnswer>(
        '/api/v1/me/orgs/switch',
        'scope' in variables ? { scope: variables.scope } : { orgId: variables.orgId },
        { signal: variables.signal },
      ),
    onSuccess: async (answer, variables) => {
      const postedOrgId = 'orgId' in variables ? variables.orgId : null;
      const scope = answer.scope;
      const orgId = scope === 'personal' ? null : (answer.orgId ?? postedOrgId);
      // A chosen personal scope is a destination, not an attempt: it reopens
      // the record so a later `unset` scope selects an org again, and it wins
      // over an auto-selection still in flight — that attempt's late answer is
      // discarded by the record's `in-flight` guard (#1849, L1). An explicit
      // organization choice settles the record it superseded, so a later
      // `unset` scope re-arms it (#1849, M1). The implicit selection settles
      // only while it is still in flight, so its late answer cannot reopen a
      // record an explicit choice owns. A logout during the request leaves no
      // user to record against.
      if (userId) {
        if (scope === 'personal') resetAutoSelect(userId);
        else if (variables.navigate) settleChosenAutoSelect(userId);
        else settleAutoSelect(userId);
      }
      // The active scope is server state (the `active_org_id` / `active_scope`
      // cookies) that has just changed. Flip the cached flag and scope immediately
      // so scope-keyed queries re-resolve on this tick instead of waiting for the
      // /api/v1/me/orgs refetch, which would leave the old scope's key observed
      // while the new cookie is already live.
      queryClient.setQueryData<OrgsPayload>(['orgs'], (previous) => withActiveOrg(previous, orgId));
      void queryClient.invalidateQueries({ queryKey: ['orgs'] });

      // Permission scopes, entitlements, the effective plan, the AI budget and
      // the report inbox are all resolved from the active scope on the server, so
      // every one of them is now a stale answer about the previous scope. The
      // scope-partitioned pair is only marked stale: refetching now would write
      // the new scope's payload under the outgoing scope's key. The remaining
      // scope-keyed lists (`activeOrg.id` in the key) are not invalidated at all
      // for the same reason — the key change is what drives their refetch
      // (#135, #216).
      invalidateAuthority(queryClient, { refetchPartitioned: false });
      // Aggregates that cannot be partitioned are marked stale so the previous
      // scope's counts are not served under the new one (#1710).
      invalidateScopeContent(queryClient);

      // `navigate` is only set for an explicit user-initiated switch. The
      // implicit auto-select below must not push a dashboard URL: it runs right
      // after login and would override the `?next=` deep link (#458).
      if (!variables.navigate) return;

      // The area layouts read the space from these cookies on the server, and an
      // explicit switch can land on the page already on screen, where no
      // navigation reports it. Re-render the server tree so the sidebar drops
      // (or regains) the shared-space entries in the same step as the cookie
      // change.
      router.refresh();

      if (scope === 'personal') {
        router.push('/app');
        return;
      }

      const targetOrgId = answer.orgId ?? postedOrgId;
      if (!targetOrgId) {
        router.push('/app');
        return;
      }

      // The area is a function of the *new* org's permissions, so read them
      // under the new cookie before deciding; the outgoing org's map describes a
      // role this caller no longer holds. `fetchQuery` also writes the answer
      // under the new org's key, which is what the shell reads next.
      let area: DashboardArea = '/app';
      try {
        const fresh = await queryClient.fetchQuery({
          queryKey: permissionKeys.org(targetOrgId),
          // `fetchQuery` stores whatever the endpoint answers under `orgId`'s
          // key. A payload that names another org is a request that raced the
          // cookie change; refusing it inside the query function rejects the
          // result instead of caching it under the new key (design §3.4).
          queryFn: async () => {
            const payload = await fetchPermissions();
            if (payload.orgId !== targetOrgId) {
              throw new Error(
                `permissions payload names ${payload.orgId}, expected ${targetOrgId}`,
              );
            }
            return payload;
          },
          staleTime: 0,
        });
        area = resolveDashboardArea(fresh.permissions);
      } catch {
        // The switch itself succeeded and the shell will retry the map; falling
        // through to `/app` beats stranding the caller on the old page.
      }
      router.push(area);
    },
    onError: (_error, variables) => {
      // A user-initiated switch reports its own failure at the call site; only
      // the implicit first-org selection is otherwise silent, and it must not
      // stay latched: the switch already ran, so a refetch can never retry it.
      // Recording the failure here reaches every instance, so the gate that
      // offers the retry renders it wherever the caller lands.
      //
      // The explicit choice cancelled the auto-selection before it posted. If
      // the choice fails, that cancelled attempt is the only way back to a
      // scope, so reopen it and let the effect post again; a failure of the
      // auto-selection itself keeps its own retry.
      if (variables.navigate) {
        if (userId) rearmSupersededAutoSelect(userId);
        return;
      }
      if (userId) failAutoSelect(userId);
    },
  });

  const activeOrg = orgs.find((o) => o.isActive) || null;
  const rawAccountType: unknown = user?.app_metadata.account_type;
  const jwtAccountType = typeof rawAccountType === 'string' ? rawAccountType : undefined;
  const needsOnboarding = resolveNeedsOnboarding({
    orgsCount: orgs.length,
    isPending,
    isFetching,
    accountType: jwtAccountType,
  });

  const firstOrg = orgs[0];

  // The record cannot follow a user change by itself: logout and a new
  // identity have to reset it, or the next session inherits this one's answer.
  useEffect(() => {
    syncAutoSelectUser(userId);
  }, [userId, syncAutoSelectUser]);

  // A settled record claims the choice succeeded. A success sets the scope to
  // `org` synchronously, so a live `unset` scope with a membership left means
  // the server no longer honours that choice (the caller was removed from the
  // active org while the tab was open). Reopen the record once; the effect
  // below posts again, and a failure then reaches the gate's retry instead of a
  // skeleton with no way out (#1849, M1).
  useEffect(() => {
    if (!userId) return;
    if (
      !shouldRearmSettledAutoSelect({
        activeScope,
        orgsCount: orgs.length,
        activeOrgId: activeOrg?.id ?? null,
        orgsLoading: isLoading,
        record: autoSelectStatus,
      })
    ) {
      return;
    }
    rearmSettledAutoSelect(userId);
  }, [
    userId,
    activeScope,
    orgs.length,
    activeOrg?.id,
    isLoading,
    autoSelectStatus,
    rearmSettledAutoSelect,
  ]);

  useEffect(() => {
    if (needsOnboarding || !firstOrg || !userId) return;
    if (
      !shouldAutoSelectFirstOrg({
        activeScope,
        orgsCount: orgs.length,
        activeOrgId: activeOrg?.id ?? null,
        orgsLoading: isLoading,
        autoSelectError: autoSelectStatus === 'failed',
        attempted: autoSelectStatus !== 'idle',
      })
    ) {
      return;
    }
    // The render snapshot cannot see a sibling instance's claim in the same
    // commit; the claim is the single flight. A loser returns without posting
    // and reads the shared status on its next render.
    if (!claimAutoSelect(userId)) return;
    // No `navigate`: right after login this runs while the user is being
    // routed to the `?next=` deep link, and a dashboard push would win (#458).
    switchOrgMutation.mutate({ orgId: firstOrg.id, signal: autoSelectSignal(userId) });
  }, [
    needsOnboarding,
    firstOrg,
    activeScope,
    orgs.length,
    activeOrg?.id,
    isLoading,
    autoSelectStatus,
    userId,
    switchOrgMutation,
    claimAutoSelect,
    autoSelectSignal,
  ]);

  // Re-arm the one-shot selection for an explicit retry. The effect above owns
  // the request, so this only reopens the record and lets it run; a second
  // failure lands back in `onError`, never in a loop.
  const retryAutoSelect = () => {
    if (userId) rearmAutoSelect(userId);
  };

  const switchScopeAndWait = useCallback(
    (body: { orgId: string } | { scope: 'personal' }) =>
      switchScope(queryClient, autoSelect, userId, body),
    [queryClient, autoSelect, userId],
  );

  return {
    switchScope: switchScopeAndWait,
    orgs,
    activeOrg,
    activeScope,
    isLoading,
    isError,
    /**
     * `['orgs']` has an answer on screen. A failed background refetch keeps the
     * cached payload (`status: 'error'`, data present), so a gate must not treat
     * `isError` alone as "nothing to read" (#1710, M1).
     */
    hasOrgsData: data !== undefined,
    refetch,
    // The JWT claim is the caller's declared persona. Only the onboarding
    // exception reads it (the landing's `/setup*` split); authorization never
    // does, and no area is chosen from it.
    accountType: jwtAccountType,
    // `true` until `['orgs']` settles. Org-scoped list queries gate on this so
    // they do not fetch under a `null` org and then refetch under the real one
    // (content → skeleton → content flicker on a cold load).
    isPending,
    // `true` whenever a request is in flight, including a background refetch
    // over cached data. The onboarding guards need the settled rule
    // (`!isPending && !isFetching`) so they never decide on stale data (#305).
    isFetching,
    needsOnboarding,
    switchOrg: (orgId: string) => {
      if (userId) supersedeAutoSelect(userId);
      switchOrgMutation.mutate({ orgId, navigate: true });
    },
    switchToPersonal: () => {
      if (userId) supersedeAutoSelect(userId);
      switchOrgMutation.mutate({ scope: 'personal', navigate: true });
    },
    isSwitching: switchOrgMutation.isPending,
    /**
     * The first-org auto-selection failed. The caller's active org is still
     * `null`, so the permission map describes the personal layer; a surface that
     * decides from it must retry the switch, not treat the absence as a denial.
     */
    autoSelectError: autoSelectStatus === 'failed',
    retryAutoSelect,
  };
}

export const OrgsContext = createContext<ReturnType<typeof useOrgsState> | null>(null);

export function useOrgs() {
  const value = useContext(OrgsContext);
  if (!value) {
    throw new Error('useOrgs must be used within an OrgsProvider');
  }
  return value;
}

/** For a caller that awaits the answer of its own switch (the post-checkout pages). */
export function useSwitchScope() {
  return useOrgs().switchScope;
}
