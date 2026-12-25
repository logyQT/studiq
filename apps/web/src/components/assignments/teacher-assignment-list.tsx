'use client';

import { Badge } from '@studiq/ui';
import { useLocale, useTranslations } from 'next-intl';
import { AssignmentCard } from '@/components/assignments/assignment-card';
import {
  AssignmentListFrame,
  AssignmentListGrid,
} from '@/components/assignments/assignment-list-shell';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import {
  DEFAULT_TEACHER_ASSIGNMENT_STATUS,
  filterTeacherAssignments,
  filterTeacherAssignmentsByStatus,
  sortTeacherAssignments,
  teacherAssignmentSortOptions,
  teacherAssignmentState,
  teacherAssignmentStatusOptions,
  type TeacherAssignmentStatus,
} from '@/lib/student-assignment-list';

export interface TeacherAssignment {
  id: string;
  title: string;
  description: string | null;
  status: 'draft' | 'published';
  start_time: string | null;
  deadline: string | null;
  question_count: number;
  total_points: number;
  created_at: string | null;
  updated_at?: string | null;
}

interface TeacherAssignmentListProps {
  assignments: TeacherAssignment[];
  search: string;
  sort: string;
  status: TeacherAssignmentStatus;
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  onStatusChange: (value: string) => void;
}

/**
 * The teacher assignment list: search, status and sort above the three-column
 * card grid. Filtering and sorting stay on the client, because the endpoint
 * returns every row for the caller and takes no query parameters.
 */
export function TeacherAssignmentList({
  assignments,
  search,
  sort,
  status,
  onSearchChange,
  onSortChange,
  onStatusChange,
}: TeacherAssignmentListProps) {
  const t = useTranslations('EduAssignmentsPage');
  const tCommon = useTranslations('Common');
  const locale = useLocale();
  const now = new Date();

  const searched = filterTeacherAssignments(assignments, search);
  const filtered = filterTeacherAssignmentsByStatus(searched, status, now);
  const ordered = sortTeacherAssignments(filtered, sort);
  const activeFilters = status === 'all' ? 0 : 1;
  const emptyView = resolveListEmptyView({
    visibleCount: filtered.length,
    query: search,
    activeFilters,
  });

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString(locale);
  };

  return (
    <AssignmentListFrame
      t={t}
      search={search}
      onSearchChange={onSearchChange}
      status={status}
      onStatusChange={onStatusChange}
      statusOptions={teacherAssignmentStatusOptions(t, tCommon)}
      statusLabel={t('filter_status_label')}
      onClearFilters={() => {
        onSearchChange('');
        onStatusChange(DEFAULT_TEACHER_ASSIGNMENT_STATUS);
      }}
      sort={sort}
      onSortChange={onSortChange}
      sortOptions={teacherAssignmentSortOptions(tCommon)}
      emptyView={emptyView}
    >
      <AssignmentListGrid>
        {ordered.map((assignment) => {
          const state = teacherAssignmentState(assignment, now);
          const label =
            state === 'draft'
              ? t('draft')
              : state === 'scheduled'
                ? t('scheduled')
                : t('published');

          return (
            <AssignmentCard
              key={assignment.id}
              href={`/edu/assignments/${assignment.id}`}
              title={assignment.title}
              badge={
                <Badge
                  variant={
                    state === 'published'
                      ? 'default'
                      : state === 'scheduled'
                        ? 'outline'
                        : 'secondary'
                  }
                  className={
                    state === 'scheduled'
                      ? 'shrink-0 border-chart-4/30 bg-chart-4/10 text-chart-4'
                      : 'shrink-0'
                  }
                >
                  {label}
                </Badge>
              }
              description={assignment.description}
              meta={
                <>
                  <span>{t('questions', { count: assignment.question_count })}</span>
                  <span>{t('pts', { count: assignment.total_points })}</span>
                  {assignment.deadline && (
                    <span>{t('due', { date: formatDate(assignment.deadline) })}</span>
                  )}
                </>
              }
            />
          );
        })}
      </AssignmentListGrid>
    </AssignmentListFrame>
  );
}
