'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { useOrgs } from '@/hooks/use-orgs';
import { ChecklistCard } from '@/components/shared/checklist-card';

const DISMISS_KEY = 'onboarding_dismissed';

/** The endpoints answer `{ success, data }`; an unwrapped body is accepted too. */
function envelopeData(body: unknown): unknown {
  return typeof body === 'object' && body !== null && 'data' in body ? body.data : body;
}

function countOf(value: unknown): number {
  return Array.isArray(value) ? value.length : 0;
}

/** `totalQuestions + totalFlashcards` from the teacher stats payload, missing fields as 0. */
function contentTotal(data: unknown): number {
  if (typeof data !== 'object' || data === null) return 0;
  const questions =
    'totalQuestions' in data && typeof data.totalQuestions === 'number' ? data.totalQuestions : 0;
  const flashcards =
    'totalFlashcards' in data && typeof data.totalFlashcards === 'number'
      ? data.totalFlashcards
      : 0;
  return questions + flashcards;
}

type ChecklistItem = {
  key: string;
  labelKey: string;
  href: string;
  done: boolean;
};

export function OnboardingChecklist() {
  const t = useTranslations('OnboardingChecklist');
  const { user } = useAuth();
  const { orgs } = useOrgs();
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(DISMISS_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [memberCount, setMemberCount] = useState(0);
  const [groupCount, setGroupCount] = useState(0);
  const [hasContent, setHasContent] = useState(false);

  // orgRoleName is the org_roles row name ('admin'/'teacher'/'member'),
  // a different concept from account_type ('educator'/'manager') — only
  // account_type is meaningful to compare against those two literals.
  // `app_metadata` is an untyped Supabase map; `account_type` must be narrowed.
  const rawAccountType: unknown = user?.app_metadata.account_type;
  const accountType = typeof rawAccountType === 'string' ? rawAccountType : undefined;
  // A manager has its own card on /manage (#1328): the /edu steps are not theirs.
  const isStaff = accountType === 'educator';

  const loadOrgCounts = useCallback(async () => {
    if (!isStaff) return;
    try {
      const [membersResponse, groupsResponse] = await Promise.all([
        fetch('/api/v1/organization/members'),
        fetch('/api/v1/organization/groups'),
      ]);
      const membersBody: unknown = await membersResponse.json();
      const groupsBody: unknown = await groupsResponse.json();
      setMemberCount(countOf(envelopeData(membersBody)));
      setGroupCount(countOf(envelopeData(groupsBody)));
    } catch {
      // An unavailable count must not turn into a false "done" tick.
    }
  }, [isStaff]);

  useOrgScopedLoad(loadOrgCounts);

  useEffect(() => {
    if (!isStaff || orgs.length === 0) return undefined;

    const controller = new AbortController();

    fetch('/api/v1/stats/teacher', { signal: controller.signal })
      .then(async (r) => {
        const body: unknown = await r.json();
        return body;
      })
      .then((d) => setHasContent(contentTotal(envelopeData(d)) > 0))
      .catch(() => {});

    return () => controller.abort();
  }, [isStaff, orgs]);

  // The steps are the teacher's: a manager has the card of /manage, not this one (#1328).
  if (dismissed || orgs.length === 0 || !isStaff) return null;

  const items: ChecklistItem[] = [
    { key: 'content', labelKey: 'create_content', href: '/edu/flashcards', done: hasContent },
    { key: 'group', labelKey: 'create_group', href: '/edu/groups', done: groupCount > 0 },
    {
      key: 'invite',
      labelKey: 'invite_students',
      href: '/edu/groups',
      done: memberCount > 1,
    },
  ];

  const allDone = items.every((i) => i.done);

  function handleDismiss() {
    setDismissed(true);
    localStorage.setItem(DISMISS_KEY, 'true');
  }

  return (
    <ChecklistCard
      t={t}
      allDone={allDone}
      onDismiss={handleDismiss}
      items={items.map((item) => ({ ...item, label: t(item.labelKey) }))}
    />
  );
}
