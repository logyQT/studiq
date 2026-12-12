'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useApiQuery } from '@/hooks/use-api';
import { readClassStep } from '@/hooks/use-class-steps';
import { useGroupOptions } from '@/hooks/use-group-options';
import { useOrgs } from '@/hooks/use-orgs';
import { DEFAULT_COLLECTION_FILTERS } from '@/lib/collection-filters';
import { allStepsDone, checklistSteps, type ChecklistStats } from '@/lib/onboarding-checklist';
import { flashcardKeys, studentAssignmentKeys, studentStatsKeys } from '@/lib/query-keys';
import { ChecklistCard } from '@/components/shared/checklist-card';

const DISMISS_KEY = 'app_onboarding_dismissed';

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

export function OnboardingChecklist() {
  const t = useTranslations('AppOnboarding');
  const { activeOrg, isPending: orgsPending } = useOrgs();
  const { myGroupIds, ready: groupsReady } = useGroupOptions();
  const orgId = activeOrg?.id;
  // A class student is a member of a class of the active organization, whatever the account type.
  const classOrgId = myGroupIds.length > 0 ? orgId : undefined;
  // Per organization, so a second class shows its steps again.
  const dismissKey = classOrgId ? `${DISMISS_KEY}:${classOrgId}` : DISMISS_KEY;

  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  // Same key and options as the dashboard counters so both share one cache
  // entry and refetch on every mount (#347).
  const { data: stats, isLoading } = useApiQuery<ChecklistStats>({
    queryKey: studentStatsKeys.all,
    url: '/api/v1/stats/student',
    staleTime: 0,
  });
  const groups = myGroupIds.join(',');
  const sharedDecks = useApiQuery<{ items: unknown[] }>({
    queryKey: flashcardKeys.decks.list({ groups, orgId }),
    url: `/api/v1/flashcards/decks?limit=1&groups=${groups}`,
    enabled: !!classOrgId,
  });
  // Same query as the upcoming assignments card.
  const assignments = useApiQuery<unknown[]>({
    queryKey: studentAssignmentKeys.all,
    url: '/api/v1/assignments',
    staleTime: 60_000,
    enabled: !!classOrgId,
  });

  // Wait for the situation, or the card shows one list and then swaps it for the other.
  const pending =
    orgsPending ||
    !groupsReady ||
    isLoading ||
    (!!classOrgId && (sharedDecks.isLoading || assignments.isLoading));
  if (pending || dismissedKey === dismissKey || readFlag(dismissKey)) return null;

  const items = checklistSteps(
    stats,
    classOrgId
      ? {
          hasSharedDeck: (sharedDecks.data?.items.length ?? 0) > 0,
          openedSharedDeck: readClassStep('shared_deck', classOrgId),
          hasAssignments: (assignments.data?.length ?? 0) > 0,
          openedAssignments: readClassStep('assignments', classOrgId),
        }
      : null,
  );
  const allDone = allStepsDone(items);

  function handleDismiss() {
    setDismissedKey(dismissKey);
    try {
      localStorage.setItem(dismissKey, 'true');
    } catch {
      /* ignore */
    }
  }

  // The deck list keeps its filters in storage; the class step opens it on the class decks.
  function showClassDecks() {
    try {
      localStorage.setItem(
        'flashcard_decks_filters',
        JSON.stringify({ ...DEFAULT_COLLECTION_FILTERS, groupIds: myGroupIds }),
      );
    } catch {
      /* ignore */
    }
  }

  return (
    <ChecklistCard
      t={t}
      allDone={allDone}
      onDismiss={handleDismiss}
      items={items.map((item) => ({
        ...item,
        label: t(item.key),
        badge: item.optional ? t('optional') : undefined,
        onClick: item.key === 'open_class_deck' ? showClassDecks : undefined,
      }))}
    />
  );
}
