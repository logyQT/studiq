'use client';

import type { QuestionUsage } from '@studiq/server/models/question-usage.model';
import { Badge } from '@studiq/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { apiPost } from '@/lib/api';
import { questionKeys } from '@/lib/query-keys';
import { bulkDeleteImpact } from '@/lib/question-usage-impact';
import { useQuery } from '@tanstack/react-query';

/** Usage of the listed items, in one request (#1323). */
export function useQuestionUsage(ids: string[]) {
  const { data } = useQuery({
    queryKey: [...questionKeys.all, 'usage', ids],
    queryFn: () => apiPost<Record<string, QuestionUsage>>('/api/v1/questions/usage', { ids }),
    enabled: ids.length > 0,
  });
  return data ?? {};
}

function counts(usage: QuestionUsage) {
  return {
    quizzes: usage.quizzes.length + usage.hiddenQuizzes,
    assignments: usage.assignments.length + usage.hiddenAssignments,
  };
}

export function QuestionUsageBadge({ usage }: { usage: QuestionUsage | undefined }) {
  const t = useTranslations('QuestionUsage');
  if (!usage) return null;
  const { quizzes, assignments } = counts(usage);
  const parts = [
    quizzes > 0 && t('quizzes', { count: quizzes }),
    assignments > 0 && t('assignments', { count: assignments }),
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <Badge variant="outline" className="text-xs font-normal">
      {parts.join(' · ')}
    </Badge>
  );
}

/** The "Used in" section of the editor. */
export function QuestionUsageList({ usage }: { usage: QuestionUsage | undefined }) {
  const t = useTranslations('QuestionUsage');
  if (!usage) return null;
  const { quizzes, assignments } = counts(usage);
  const hidden = usage.hiddenQuizzes + usage.hiddenAssignments;
  return (
    <section className="space-y-1 text-sm">
      <h3 className="font-medium">{t('title')}</h3>
      {quizzes + assignments === 0 && <p className="text-muted-foreground">{t('empty')}</p>}
      <ul>
        {usage.quizzes.map((quiz) => (
          <li key={quiz.id}>
            <Link className="underline" href={`/edu/quizzes/${quiz.id}/edit`}>
              {quiz.name}
            </Link>
          </li>
        ))}
        {usage.assignments.map((run) => (
          <li key={run.id}>
            <Link className="underline" href={`/edu/assignments/${run.id}`}>
              {run.title}
            </Link>{' '}
            <span className="text-muted-foreground">({t(`status_${run.status}`)})</span>
          </li>
        ))}
      </ul>
      {hidden > 0 && <p className="text-muted-foreground">{t('hidden', { count: hidden })}</p>}
    </section>
  );
}

/** What a delete does to the quizzes that use the item, or the given text when none does. */
export function useDeleteImpact(usage: QuestionUsage | undefined, fallback: string) {
  const t = useTranslations('QuestionUsage');
  if (!usage) return fallback;
  const { quizzes, assignments } = counts(usage);
  if (quizzes + assignments === 0) return fallback;
  return [
    quizzes > 0 &&
      t('impact_quizzes', {
        count: quizzes,
        names: [
          ...usage.quizzes.map((quiz) => quiz.name),
          ...(usage.hiddenQuizzes > 0 ? [t('hidden', { count: usage.hiddenQuizzes })] : []),
        ].join(', '),
      }),
    assignments > 0 && t('impact_assignments'),
  ]
    .filter(Boolean)
    .join(' ');
}

/** The bulk delete text: the given one, then the quizzes and runs that use any selected item. */
export function useBulkDeleteImpact(
  usages: ReadonlyArray<QuestionUsage | undefined>,
  description: string,
) {
  const t = useTranslations('QuestionUsage');
  const { quizNames, hiddenQuizzes, assignments } = bulkDeleteImpact(usages);
  const names = [...quizNames, ...(hiddenQuizzes ? [t('bulk_impact_hidden')] : [])];
  return [
    description,
    names.length > 0 && t('bulk_impact_quizzes', { names: names.join(', ') }),
    assignments && t('impact_assignments'),
  ]
    .filter(Boolean)
    .join(' ');
}
