'use client';

import { AccountType, type EntitlementProfile, isAccountType } from '@studiq/authz';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { ChecklistCard } from '@/components/shared/checklist-card';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { readClassStep } from '@/hooks/use-class-steps';
import { useEntitlement } from '@/hooks/use-entitlement';
import { useEntitlements } from '@/hooks/use-entitlements';
import { useGroupOptions } from '@/hooks/use-group-options';
import { useOrgs } from '@/hooks/use-orgs';
import { apiPost } from '@/lib/api';
import { DEFAULT_COLLECTION_FILTERS } from '@/lib/collection-filters';
import { ORG_MEMBERS_URL } from '@/lib/nav-prefetch';
import {
  allStepsDone,
  type ChecklistRead,
  claimChecklistEvent,
  type FlagStorage,
  getOnboardingSteps,
  onboardingStorageKeys,
  readStoredFlag,
  resolveChecklistGate,
  type StudentChecklistStats,
  writeStoredFlag,
} from '@/lib/onboarding-steps';
import {
  flashcardKeys,
  organizationKeys,
  studentAssignmentKeys,
  studentStatsKeys,
  teacherStatsKeys,
} from '@/lib/query-keys';

interface RoleRow {
  id: string;
  orgRoleName: string;
  entitlementProfile: EntitlementProfile;
}

interface TeacherStatsPayload {
  totalQuestions?: number;
  totalFlashcards?: number;
}

interface OrganizationBranding {
  logo_url?: string | null;
  brand_color?: string | null;
}

/** Every read is fresh on each mount, so a step ticks when the caller comes back (#347). */
const FRESH = { staleTime: 0, refetchOnWindowFocus: false } as const;

function browserStorage(): FlagStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The one "Next steps" card of `/app`, `/edu` and `/manage` (ADR-0016 §4.10). */
export function NextStepsChecklist({ persona }: { persona: AccountType }) {
  const t = useTranslations('NextSteps');
  const { user, isLoading: authLoading } = useAuth();
  const { activeOrg, isPending: orgsPending, isError: orgsError, hasOrgsData } = useOrgs();
  const {
    isPending: entitlementsPending,
    isError: entitlementsError,
    data: entitlementsData,
  } = useEntitlements();
  const canBrand = useEntitlement()('branding');
  const orgsReadFailed = orgsError && !hasOrgsData;
  const entitlementsReadFailed = entitlementsError && entitlementsData === undefined;

  const rawAccountType: unknown = user?.app_metadata.account_type;
  const accountType = isAccountType(rawAccountType) ? rawAccountType : undefined;
  const personaMatches = !authLoading && !!user && accountType === persona;
  const orgId = activeOrg?.id;
  const hasOrg = !!orgId;

  const {
    myGroupIds,
    ready: groupsReady,
    isError: groupsError,
  } = useGroupOptions(persona === AccountType.STUDENT && personaMatches && !orgsPending);
  const inClass = persona === AccountType.STUDENT && myGroupIds.length > 0 && hasOrg;
  const classOrgId = inClass ? orgId : undefined;
  const groupsParam = myGroupIds.join(',');

  const storageKeys = onboardingStorageKeys({ persona, orgId, inClass });
  const dismissKey = storageKeys?.dismiss;
  const completedKey = storageKeys?.completed;
  const [dismissedKeys, setDismissedKeys] = useState<string[]>([]);
  const storage = browserStorage();
  const dismissed =
    !!dismissKey &&
    (dismissedKeys.includes(dismissKey) ||
      (storage !== null && readStoredFlag(storage, dismissKey)));

  const studentEnabled = persona === AccountType.STUDENT && personaMatches && !orgsPending;
  const managerEnabled =
    persona === AccountType.MANAGER && personaMatches && !orgsPending && hasOrg;
  const educatorEnabled =
    persona === AccountType.EDUCATOR && personaMatches && !orgsPending && hasOrg;
  const studentReadsEnabled = studentEnabled && !dismissed;
  const orgReadsEnabled = (managerEnabled || educatorEnabled) && !dismissed;

  const stats = useApiQuery<StudentChecklistStats>({
    queryKey: studentStatsKeys.all,
    url: '/api/v1/stats/student',
    enabled: studentReadsEnabled,
    ...FRESH,
  });
  const sharedDecks = useApiQuery<{ items: unknown[] }>({
    queryKey: flashcardKeys.decks.list({ groups: groupsParam, orgId }),
    url: `/api/v1/flashcards/decks?limit=1&groups=${groupsParam}`,
    enabled: studentReadsEnabled && !!classOrgId,
    ...FRESH,
  });
  const assignments = useApiQuery<unknown[]>({
    queryKey: studentAssignmentKeys.all,
    url: '/api/v1/assignments',
    enabled: studentReadsEnabled && !!classOrgId,
    ...FRESH,
  });
  const members = useApiQuery<RoleRow[]>({
    queryKey: organizationKeys.members(orgId),
    url: ORG_MEMBERS_URL,
    enabled: orgReadsEnabled,
    ...FRESH,
  });
  const groups = useApiQuery<unknown[]>({
    queryKey: organizationKeys.groups(orgId),
    url: '/api/v1/organization/groups',
    enabled: orgReadsEnabled,
    ...FRESH,
  });
  const teacherStats = useApiQuery<TeacherStatsPayload>({
    queryKey: teacherStatsKeys.overview(orgId ?? null),
    url: '/api/v1/stats/teacher',
    enabled: educatorEnabled && !dismissed,
    ...FRESH,
  });
  const organization = useApiQuery<OrganizationBranding>({
    queryKey: ['organization', orgId],
    url: orgId ? `/api/v1/organization/${orgId}` : '',
    enabled: managerEnabled && canBrand && !dismissed,
    ...FRESH,
  });

  const managerReads: ChecklistRead[] = [members, groups];
  if (canBrand) managerReads.push(organization);

  const gate =
    persona === AccountType.MANAGER
      ? resolveChecklistGate({
          enabled: managerEnabled,
          dismissed,
          entitlementsPending,
          entitlementsError: entitlementsReadFailed,
          orgsError: orgsReadFailed,
          reads: managerReads,
        })
      : persona === AccountType.EDUCATOR
        ? resolveChecklistGate({
            enabled: educatorEnabled,
            dismissed,
            orgsError: orgsReadFailed,
            reads: [teacherStats, groups, members],
          })
        : resolveChecklistGate({
            enabled: studentEnabled && !groupsError,
            dismissed,
            pending: !groupsReady,
            orgsError: orgsReadFailed,
            reads: classOrgId ? [stats, sharedDecks, assignments] : [stats],
          });

  const steps =
    persona === AccountType.MANAGER
      ? getOnboardingSteps({
          persona: AccountType.MANAGER,
          manager: {
            // The system admin role cannot be renamed (guard_system_org_role_identity);
            // a custom role classifies by its entitlement profile.
            hasTeacher: (members.data ?? []).some(
              (member) =>
                member.entitlementProfile === 'all' &&
                member.orgRoleName !== 'admin' &&
                member.id !== user?.id,
            ),
            groupCount: (groups.data ?? []).length,
            canBrand,
            branded: !!(organization.data?.logo_url || organization.data?.brand_color),
          },
        })
      : persona === AccountType.EDUCATOR
        ? getOnboardingSteps({
            persona: AccountType.EDUCATOR,
            educator: {
              contentTotal:
                (teacherStats.data?.totalQuestions ?? 0) +
                (teacherStats.data?.totalFlashcards ?? 0),
              groupCount: (groups.data ?? []).length,
              hasStudent: (members.data ?? []).some(
                (member) => member.entitlementProfile === 'learner',
              ),
            },
          })
        : getOnboardingSteps({
            persona: AccountType.STUDENT,
            membership:
              inClass && classOrgId
                ? {
                    hasSharedDeck: (sharedDecks.data?.items.length ?? 0) > 0,
                    openedSharedDeck: readClassStep('shared_deck', classOrgId),
                    hasAssignments: (assignments.data?.length ?? 0) > 0,
                    openedAssignments: readClassStep('assignments', classOrgId),
                  }
                : null,
            stats: stats.data,
          });

  const allDone = allStepsDone(steps);
  const eventSentRef = useRef(false);

  useEffect(() => {
    if (gate !== 'ready' || !allDone || !completedKey) return;
    if (eventSentRef.current) return;
    eventSentRef.current = true;
    const store = browserStorage();
    if (!store || claimChecklistEvent(store, completedKey)) {
      void apiPost('/api/v1/setup/events', {
        event: 'setup.checklist_completed',
        persona,
      }).catch(() => undefined);
    }
  }, [gate, allDone, completedKey, persona]);

  if (gate !== 'ready') return null;

  function handleDismiss() {
    if (!dismissKey) return;
    setDismissedKeys((previous) =>
      previous.includes(dismissKey) ? previous : [...previous, dismissKey],
    );
    const store = browserStorage();
    if (store) writeStoredFlag(store, dismissKey);
    void apiPost('/api/v1/setup/events', {
      event: 'setup.checklist_dismissed',
      persona,
    }).catch(() => undefined);
  }

  // The deck list keeps its filters in storage; the class step opens it on the class decks.
  function showClassDecks() {
    const store = browserStorage();
    if (!store) return;
    writeClassDeckFilters(store, myGroupIds);
  }

  return (
    <ChecklistCard
      t={t}
      allDone={allDone}
      onDismiss={handleDismiss}
      items={steps.map((item) => ({
        key: item.key,
        label: t(item.labelKey),
        href: item.href,
        done: item.done,
        badge: item.optional ? t('optional') : undefined,
        onClick: item.key === 'open_class_deck' ? showClassDecks : undefined,
      }))}
    />
  );
}

function writeClassDeckFilters(storage: FlagStorage, groupIds: string[]) {
  try {
    storage.setItem(
      'flashcard_decks_filters',
      JSON.stringify({ ...DEFAULT_COLLECTION_FILTERS, groupIds }),
    );
  } catch {
    /* ignore */
  }
}
