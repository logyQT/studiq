'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { NoResultsState } from '@/components/shared/empty-state';
import { PageToolbar } from '@/components/shared/page-toolbar';
import { SortSelect } from '@/components/shared/sort-select';
import {
  attemptsLeft,
  groupStudentAssignments,
  type StudentAssignmentAttemptState,
} from '@/lib/assignment-attempts';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import { cn } from '@/lib/utils';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  filterStudentAssignments,
  sortStudentAssignments,
  studentAssignmentSortOptions,
} from '@/lib/student-assignment-list';

export interface StudentAssignment extends StudentAssignmentAttemptState {
  id: string;
  title: string;
  description: string | null;
  deadline: string | null;
  start_time: string | null;
  time_limit_min: number | null;
  question_count: number;
  total_points: number;
  show_results: boolean;
}

function formatDate(dateStr: string | null, locale: string) {
  if (!dateStr) return '';
  return new Date(dateStr).toLocaleDateString(locale);
}

interface CardFrameProps {
  assignment: StudentAssignment;
  badge?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * One row: a single anchor over the card, its title and an optional badge above
 * the status-specific body.
 */
function CardFrame({ assignment, badge, className, children }: CardFrameProps) {
  return (
    <Link href={`/app/assignments/${assignment.id}`} className="block h-full">
      <div
        className={cn(
          'h-full rounded-lg border p-4 hover:bg-accent/50 transition-colors cursor-pointer space-y-2',
          className,
        )}
      >
        <div className="flex items-start justify-between">
          <h3 className="font-semibold">{assignment.title}</h3>
          {badge}
        </div>
        {children}
      </div>
    </Link>
  );
}

function AssignmentCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <CardFrame
      assignment={assignment}
      badge={
        <span className="text-xs bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap">
          {t('questions', { count: assignment.question_count })} ·{' '}
          {t('points', { count: assignment.total_points })}
        </span>
      }
    >
      {assignment.description && (
        <p className="text-sm text-muted-foreground line-clamp-1">{assignment.description}</p>
      )}
      <div className="flex items-center gap-4 text-xs text-muted-foreground">
        {assignment.deadline && (
          <span>{t('due', { date: formatDate(assignment.deadline, locale) })}</span>
        )}
        {assignment.time_limit_min && <span>{assignment.time_limit_min} min</span>}
        {assignment.max_attempts > 1 && (
          <span>
            {t('attempts_left', {
              left: attemptsLeft(assignment),
              total: assignment.max_attempts,
            })}
          </span>
        )}
      </div>
    </CardFrame>
  );
}

function ScheduledCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <CardFrame
      assignment={assignment}
      badge={
        <span className="text-xs bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap">
          {t('scheduled_badge')}
        </span>
      }
    >
      <p className="text-xs text-muted-foreground">
        {t('opens', { date: formatDate(assignment.start_time, locale) })}
      </p>
    </CardFrame>
  );
}

function ClosedCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <CardFrame assignment={assignment} className="opacity-60">
      <p className="text-xs text-muted-foreground">
        {t('closed_on', { date: formatDate(assignment.deadline, locale) })}
      </p>
    </CardFrame>
  );
}

function CompletedCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();
  const lastCompleted = assignment.last_completed_attempt;

  return (
    <CardFrame
      assignment={assignment}
      badge={
        <span className="text-xs text-muted-foreground">
          {assignment.show_results && lastCompleted ? (
            <>
              {lastCompleted.score}/{lastCompleted.total_points || lastCompleted.total_questions}
            </>
          ) : (
            t('results_hidden')
          )}
        </span>
      }
    >
      <div className="flex items-center gap-4 text-xs text-muted-foreground">
        <span>
          {t('completed_on', {
            date: formatDate(lastCompleted?.completed_at ?? null, locale),
          })}
        </span>
      </div>
    </CardFrame>
  );
}

/** One status bucket: its `name (n)` heading over a one-column, then two-column grid. */
function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
        {heading}
      </h2>
      <div className="grid gap-3 lg:grid-cols-2">{children}</div>
    </section>
  );
}

interface StudentAssignmentListProps {
  assignments: StudentAssignment[];
  search: string;
  sort: string;
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortOrder: string) => void;
}

/**
 * The student assignment list: search and sort above the status sections.
 * Filtering and sorting stay on the client, because the endpoint returns every
 * row for the caller and takes no query parameters.
 */
export function StudentAssignmentList({
  assignments,
  search,
  sort,
  onSearchChange,
  onSortChange,
}: StudentAssignmentListProps) {
  const t = useTranslations('AppAssignmentsPage');
  const [sortBy = '', sortOrder = ''] = (sort || DEFAULT_STUDENT_ASSIGNMENT_SORT).split(':');

  const visible = filterStudentAssignments(assignments, search);
  const { scheduled, pending, inProgress, closed, completed } = groupStudentAssignments(
    visible,
    new Date(),
  );
  const emptyView = resolveListEmptyView({ visibleCount: visible.length, query: search });
  const ordered = <T extends StudentAssignment>(rows: readonly T[]) =>
    sortStudentAssignments(rows, sort);

  return (
    <div className="space-y-6">
      <PageToolbar
        search={{
          value: search,
          onChange: onSearchChange,
          placeholder: t('search_placeholder'),
          ariaLabel: t('search_placeholder'),
          clearLabel: t('clear_search'),
        }}
      >
        <SortSelect
          sortBy={sortBy}
          sortOrder={sortOrder}
          onChange={onSortChange}
          options={studentAssignmentSortOptions(t)}
          triggerClassName="w-48 truncate"
          ariaLabel={t('sort_label')}
        />
      </PageToolbar>

      {emptyView.kind === 'no-results' ? (
        <NoResultsState
          query={emptyView.query}
          subject={t('no_results_subject')}
          onClear={() => onSearchChange('')}
        />
      ) : (
        <>
          {scheduled.length > 0 && (
            <Section heading={t('scheduled', { count: scheduled.length })}>
              {ordered(scheduled).map((a) => (
                <ScheduledCard key={a.id} assignment={a} />
              ))}
            </Section>
          )}

          {pending.length > 0 && (
            <Section heading={t('pending', { count: pending.length })}>
              {ordered(pending).map((a) => (
                <AssignmentCard key={a.id} assignment={a} />
              ))}
            </Section>
          )}

          {inProgress.length > 0 && (
            <Section heading={t('in_progress')}>
              {ordered(inProgress).map((a) => (
                <AssignmentCard key={a.id} assignment={a} />
              ))}
            </Section>
          )}

          {closed.length > 0 && (
            <Section heading={t('closed', { count: closed.length })}>
              {ordered(closed).map((a) => (
                <ClosedCard key={a.id} assignment={a} />
              ))}
            </Section>
          )}

          {completed.length > 0 && (
            <Section heading={t('completed', { count: completed.length })}>
              {ordered(completed).map((a) => (
                <CompletedCard key={a.id} assignment={a} />
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
