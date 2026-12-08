'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useApiQuery } from '@/hooks/use-api';
import { studentStatsKeys } from '@/lib/query-keys';
import { ChecklistCard } from '@/components/shared/checklist-card';

const DISMISS_KEY = 'app_onboarding_dismissed';

interface StudentStats {
  totalQuizzes: number;
  /** `null` = no attempt had a gradable denominator yet (#619); not read here. */
  avgScore: number | null;
  totalQuestionsCreated: number;
  flashcardsPracticed: number;
  flashcardAccuracy: number;
  totalDecks: number;
  totalFlashcards: number;
  dueToday: number;
}

export function OnboardingChecklist() {
  const t = useTranslations('AppOnboarding');
  const [dismissed, setDismissed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(DISMISS_KEY) === 'true';
    } catch {
      return false;
    }
  });
  // Same key and options as the dashboard counters so both share one cache
  // entry and refetch on every mount (#347).
  const { data: stats, isLoading } = useApiQuery<StudentStats>({
    queryKey: studentStatsKeys.all,
    url: '/api/v1/stats/student',
    staleTime: 0,
  });

  if (dismissed || isLoading) return null;

  const items = [
    { key: 'create_deck', href: '/app/flashcards', done: (stats?.totalDecks ?? 0) > 0 },
    {
      key: 'add_flashcards',
      href: '/app/flashcards',
      done: (stats?.totalFlashcards ?? 0) > 0,
    },
    { key: 'take_quiz', href: '/app/study', done: (stats?.totalQuizzes ?? 0) > 0 },
    {
      key: 'review_cards',
      href: '/app/study',
      done: (stats?.dueToday ?? 0) > 0 || (stats?.flashcardsPracticed ?? 0) > 0,
    },
  ];

  const allDone = items.every((i) => i.done);

  function handleDismiss() {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, 'true');
    } catch {
      /* ignore */
    }
  }

  return (
    <ChecklistCard
      t={t}
      allDone={allDone}
      onDismiss={handleDismiss}
      items={items.map((item) => ({ ...item, label: t(item.key) }))}
    />
  );
}
