'use client';

import { Badge } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { AssignmentCard } from '@/components/assignments/assignment-card';
import {
  AssignmentListFrame,
  AssignmentListGrid,
} from '@/components/assignments/assignment-list-shell';
import {
  attemptsLeft,
  groupStudentAssignments,
  type StudentAssignmentAttemptState,
} from '@/lib/assignment-attempts';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  DEFAULT_STUDENT_ASSIGNMENT_STATUS,
  filterStudentAssignments,
  filterStudentAssignmentsByStatus,
  sortStudentAssignments,
  STUDENT_ASSIGNMENT_SECTION_ORDER,
  studentAssignmentSortOptions,
  studentAssignmentStatusOptions,
  type StudentAssignmentSection,
  type StudentAssignmentStatus,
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

interface StudentCardProps {
  assignment: StudentAssignment;
  badge?: ReactNode;
  description?: string | null;
  meta?: ReactNode;
  className?: string;
}

/** One student row: the shared assignment card at the student assignment link. */
function StudentCard({ assignment, badge, description, meta, className }: StudentCardProps) {
  return (
    <AssignmentCard
      href={`/app/assignments/${assignment.id}`}
      title={assignment.title}
      badge={badge}
      description={description}
      meta={meta}
      className={className}
    />
  );
}

function PendingAssignmentCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <StudentCard
      assignment={assignment}
      badge={
        <Badge variant="secondary" className="shrink-0 whitespace-nowrap">
          {t('questions', { count: assignment.question_count })} ·{' '}
          {t('points', { count: assignment.total_points })}
        </Badge>
      }
      description={assignment.description}
      meta={
        <>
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
        </>
      }
    />
  );
}

function ScheduledCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <StudentCard
      assignment={assignment}
      badge={
        <Badge
          variant="outline"
          className="shrink-0 whitespace-nowrap border-chart-4/30 bg-chart-4/10 text-chart-4"
        >
          {t('scheduled_badge')}
        </Badge>
      }
      meta={<span>{t('opens', { date: formatDate(assignment.start_time, locale) })}</span>}
    />
  );
}

function ClosedCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();

  return (
    <StudentCard
      assignment={assignment}
      className="opacity-60"
      meta={<span>{t('closed_on', { date: formatDate(assignment.deadline, locale) })}</span>}
    />
  );
}

function CompletedCard({ assignment }: { assignment: StudentAssignment }) {
  const t = useTranslations('AppAssignmentsPage');
  const locale = useLocale();
  const lastCompleted = assignment.last_completed_attempt;

  return (
    <StudentCard
      assignment={assignment}
      badge={
        <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
          {assignment.show_results && lastCompleted ? (
            <>
              {lastCompleted.score}/{lastCompleted.total_points || lastCompleted.total_questions}
            </>
          ) : (
            t('results_hidden')
          )}
        </span>
      }
      meta={
        <span>
          {t('completed_on', {
            date: formatDate(lastCompleted?.completed_at ?? null, locale),
          })}
        </span>
      }
    />
  );
}

/** One status bucket: its `name (n)` heading over the shared responsive card grid. */
function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">
        {heading}
      </h2>
      <AssignmentListGrid>{children}</AssignmentListGrid>
    </section>
  );
}

interface StudentAssignmentListProps {
  assignments: StudentAssignment[];
  search: string;
  sort: string;
  status: StudentAssignmentStatus;
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  onStatusChange: (value: string) => void;
}

/**
 * The student assignment list: search, status and sort above the status sections.
 * Filtering and sorting stay on the client, because the endpoint returns every
 * row for the caller and takes no query parameters.
 */
export function StudentAssignmentList({
  assignments,
  search,
  sort,
  status,
  onSearchChange,
  onSortChange,
  onStatusChange,
}: StudentAssignmentListProps) {
  const t = useTranslations('AppAssignmentsPage');
  const tCommon = useTranslations('Common');
  const now = new Date();

  const searched = filterStudentAssignments(assignments, search);
  const filtered = filterStudentAssignmentsByStatus(searched, status, now);
  const { scheduled, pending, inProgress, closed, completed } = groupStudentAssignments(
    filtered,
    now,
  );
  const activeFilters = status === 'all' ? 0 : 1;
  const emptyView = resolveListEmptyView({
    visibleCount: filtered.length,
    query: search,
    activeFilters,
  });
  const ordered = <T extends StudentAssignment>(rows: readonly T[]) =>
    sortStudentAssignments(rows, sort || DEFAULT_STUDENT_ASSIGNMENT_SORT);
  const sectionRows: Record<StudentAssignmentSection, StudentAssignment[]> = {
    inProgress,
    pending,
    scheduled,
    closed,
    completed,
  };

  return (
    <AssignmentListFrame
      t={t}
      search={search}
      onSearchChange={onSearchChange}
      status={status}
      onStatusChange={onStatusChange}
      statusOptions={studentAssignmentStatusOptions(t, tCommon)}
      statusLabel={t('filter_status_label')}
      onClearFilters={() => {
        onSearchChange('');
        onStatusChange(DEFAULT_STUDENT_ASSIGNMENT_STATUS);
      }}
      sort={sort || DEFAULT_STUDENT_ASSIGNMENT_SORT}
      onSortChange={onSortChange}
      sortOptions={studentAssignmentSortOptions(t)}
      emptyView={emptyView}
    >
      {STUDENT_ASSIGNMENT_SECTION_ORDER.map((section) => {
        const rows = sectionRows[section];
        if (rows.length === 0) return null;

        if (section === 'inProgress') {
          return (
            <Section key={section} heading={t('in_progress')}>
              {ordered(rows).map((a) => (
                <PendingAssignmentCard key={a.id} assignment={a} />
              ))}
            </Section>
          );
        }

        if (section === 'pending') {
          return (
            <Section key={section} heading={t('pending', { count: rows.length })}>
              {ordered(rows).map((a) => (
                <PendingAssignmentCard key={a.id} assignment={a} />
              ))}
            </Section>
          );
        }

        if (section === 'scheduled') {
          return (
            <Section key={section} heading={t('scheduled', { count: rows.length })}>
              {ordered(rows).map((a) => (
                <ScheduledCard key={a.id} assignment={a} />
              ))}
            </Section>
          );
        }

        if (section === 'closed') {
          return (
            <Section key={section} heading={t('closed', { count: rows.length })}>
              {ordered(rows).map((a) => (
                <ClosedCard key={a.id} assignment={a} />
              ))}
            </Section>
          );
        }

        return (
          <Section key={section} heading={t('completed', { count: rows.length })}>
            {ordered(rows).map((a) => (
              <CompletedCard key={a.id} assignment={a} />
            ))}
          </Section>
        );
      })}
    </AssignmentListFrame>
  );
}
