'use client';

import { useEffect } from 'react';
import { useGroupOptions } from '@/hooks/use-group-options';
import { useOrgs } from '@/hooks/use-orgs';

/**
 * "The student has opened it" has no server record, so it is a flag of this browser, per
 * organization (#1332). Storage can be blocked; the step then stays open.
 */
export type ClassStep = 'shared_deck' | 'assignments';

const key = (step: ClassStep, orgId: string) => `app_onboarding_${step}:${orgId}`;

export function readClassStep(step: ClassStep, orgId: string): boolean {
  try {
    return localStorage.getItem(key(step, orgId)) === 'true';
  } catch {
    return false;
  }
}

export function useMarkClassStep(step: ClassStep, when = true) {
  const orgId = useOrgs().activeOrg?.id;

  useEffect(() => {
    if (!when || !orgId) return;
    try {
      localStorage.setItem(key(step, orgId), 'true');
    } catch {
      /* ignore */
    }
  }, [step, orgId, when]);
}

/** Marks the step when the open deck is shared with one of the caller's classes. */
export function useMarkSharedDeck(groupIds: string[] | undefined) {
  const { myGroupIds } = useGroupOptions();
  useMarkClassStep('shared_deck', groupIds?.some((id) => myGroupIds.includes(id)) ?? false);
}
