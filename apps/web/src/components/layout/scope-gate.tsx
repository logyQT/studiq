'use client';

import { Skeleton } from '@studiq/ui';
import type React from 'react';
import { GateError } from '@/components/layout/gate-error';
import { useOrgs } from '@/hooks/use-orgs';
import { scopeSettleState } from '@/lib/dashboard-home';

/**
 * Holds `/app` page content until the active scope is known (#1710).
 *
 * The `/app` shell is ungated by permissions (`AreaGate` owns `/manage` and
 * `/edu`), but its pages read rows the server scopes by the `active_org_id`
 * cookie. A page mounted while the scope is still `unset` reads the personal
 * layer, and the first-org auto-selection then changes the server scope without
 * navigating — so the personal rows stay on screen under the org. This gate
 * mounts once in `AppShell` and keeps every `/app` page from issuing that read.
 *
 * The settled answer is deliberately not "an org is active": a chosen personal
 * scope and a caller with no membership are real scopes, and `scopeSettleState`
 * owns that rule. The retry re-runs the read that failed — a membership refetch,
 * or the first-org switch itself, whose one-shot latch is already spent. Only a
 * read that arrived with nothing is an error: a failed background refetch keeps
 * the cached answer, and the page stays settled (#1710, M1).
 */
export function ScopeGate({ children }: { children: React.ReactNode }) {
  const {
    orgs,
    activeOrg,
    activeScope,
    // `isPending`, not `isLoading`: before the session resolves the query is
    // disabled, so it is pending but not loading, and its empty list must not
    // read as "no memberships" — that would settle the gate and reopen the
    // pre-switch read (#1710).
    isPending: orgsPending,
    isError: orgsError,
    hasOrgsData,
    refetch: refetchOrgs,
    autoSelectError,
    retryAutoSelect,
  } = useOrgs();

  const decision = scopeSettleState({
    orgsLoading: orgsPending,
    orgsError,
    hasOrgsData,
    orgsCount: orgs.length,
    activeOrgId: activeOrg?.id ?? null,
    activeScope,
    autoSelectError,
  });

  if (decision.state === 'error') {
    const retry =
      decision.source === 'orgs'
        ? () => {
            void refetchOrgs();
          }
        : retryAutoSelect;

    return <GateError slot="scope-gate-error" namespace="ScopeGate" onRetry={retry} />;
  }

  if (decision.state === 'pending') {
    return (
      <div className="space-y-4" aria-busy="true" data-slot="scope-gate-pending">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-full max-w-xl" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
    );
  }

  return children;
}
