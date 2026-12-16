'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { ChecklistCard } from '@/components/shared/checklist-card';
import { useApiQuery } from '@/hooks/use-api';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useOrgs } from '@/hooks/use-orgs';
import {
  type ChecklistRead,
  manageChecklistSteps,
  resolveManageChecklistState,
} from '@/lib/manage-checklist';
import { ORG_MEMBERS_URL } from '@/lib/nav-prefetch';
import { organizationKeys } from '@/lib/query-keys';

interface RoleRow {
  orgRoleName: string;
}

const dismissKey = (orgId: string) => `onboarding_dismissed:manage:${orgId}`;

function readDismissed(orgId: string): boolean {
  try {
    return localStorage.getItem(dismissKey(orgId)) === 'true';
  } catch {
    return false;
  }
}

/**
 * Every read is fresh on each mount, so a step ticks when the manager comes back (#347).
 * A focus refetch is off: it would take the card off the page under a manager who only
 * looked at another window, and the mount is the return the steps must follow.
 */
const FRESH = { staleTime: 0, refetchOnWindowFocus: false } as const;

/** "Set up your organization": the getting-started card of the manager (#1328). */
export function ManageOnboardingChecklist() {
  const t = useTranslations('ManageOnboarding');
  const { activeOrg } = useOrgs();
  const orgId = activeOrg?.id;
  const canBrand = useEntitlement()('branding');
  const { isPending: entitlementsPending } = useEntitlements();
  // The orgs dismissed in this session; the stored flag covers earlier sessions.
  const [dismissedNow, setDismissedNow] = useState<string[]>([]);
  // The flag is per org, so it decides before the reads: a dismissed card opens no request.
  const dismissed = !!orgId && (dismissedNow.includes(orgId) || readDismissed(orgId));
  const enabled = !!orgId && !dismissed;

  const members = useApiQuery<RoleRow[]>({
    queryKey: organizationKeys.members(orgId),
    url: ORG_MEMBERS_URL,
    enabled,
    ...FRESH,
  });
  const groups = useApiQuery<unknown[]>({
    queryKey: organizationKeys.groups(orgId),
    url: '/api/v1/organization/groups',
    enabled,
    ...FRESH,
  });
  const invites = useApiQuery<RoleRow[]>({
    queryKey: organizationKeys.pendingInvites(orgId),
    url: '/api/v1/organization/invites?isAccepted=false',
    enabled,
    ...FRESH,
  });
  const pools = useApiQuery<{ pools: unknown[] }>({
    queryKey: organizationKeys.seatPools(orgId),
    url: '/api/v1/organization/seats/pools',
    enabled,
    ...FRESH,
  });
  const poolCount = pools.data?.pools.length ?? 0;
  const assignments = useApiQuery<unknown[]>({
    queryKey: organizationKeys.seatAssignments(orgId),
    url: '/api/v1/organization/seats/assignments',
    enabled: enabled && poolCount > 0,
    ...FRESH,
  });
  const organization = useApiQuery<{ logo_url: string | null; brand_color: string | null }>({
    queryKey: ['organization', orgId],
    url: `/api/v1/organization/${orgId}`,
    enabled: enabled && canBrand,
    ...FRESH,
  });

  // A step the plan or the organisation does not offer has no read, and no read is not a wait.
  const reads: ChecklistRead[] = [members, groups, invites, pools];
  if (poolCount > 0) reads.push(assignments);
  if (canBrand) reads.push(organization);

  const state = resolveManageChecklistState({
    hasOrg: !!orgId,
    dismissed,
    entitlementsPending,
    reads,
  });
  if (state !== 'ready') return null;

  const items = manageChecklistSteps({
    members: members.data ?? [],
    groupCount: groups.data?.length ?? 0,
    pendingInvites: invites.data ?? [],
    seatPoolCount: poolCount,
    seatsAssigned: assignments.data?.length ?? 0,
    canBrand,
    branded: !!(organization.data?.logo_url || organization.data?.brand_color),
  });

  function handleDismiss() {
    if (!orgId) return;
    setDismissedNow((prev) => [...prev, orgId]);
    try {
      localStorage.setItem(dismissKey(orgId), 'true');
    } catch {
      /* ignore */
    }
  }

  return (
    <ChecklistCard
      t={t}
      allDone={items.every((item) => item.done)}
      onDismiss={handleDismiss}
      items={items.map((item) => ({ ...item, label: t(item.key) }))}
    />
  );
}
