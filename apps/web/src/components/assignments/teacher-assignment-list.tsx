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
  filterTeacherAssignments,
  sortTeacherAssignments,
  teacherAssignmentSortOptions,
} from '@/lib/student-assignment-list';

export interface TeacherAssignment {
  id: string;
  title: string;
  description: string | null;
  status: 'draft' | 'published';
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
  onSearchChange: (value: string) => void;
  onSortChange: (sortBy: string, sortOrder: string) => void;
}

/**
 * The teacher assignment list: search and sort above the three-column card
 * grid. Filtering and sorting stay on the client, because the endpoint returns
 * every row for the caller and takes no query parameters.
 */
export function TeacherAssignmentList({
  assignments,
  search,
  sort,
  onSearchChange,
  onSortChange,
}: TeacherAssignmentListProps) {
  const t = useTranslations('EduAssignmentsPage');
  const tCommon = useTranslations('Common');
  const locale = useLocale();

  const visible = filterTeacherAssignments(assignments, search);
  const ordered = sortTeacherAssignments(visible, sort);
  const emptyView = resolveListEmptyView({ visibleCount: visible.length, query: search });

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '-';
    return new Date(dateStr).toLocaleDateString(locale);
  };

  return (
    <AssignmentListFrame
      t={t}
      search={search}
      onSearchChange={onSearchChange}
      sort={sort}
      onSortChange={onSortChange}
      sortOptions={teacherAssignmentSortOptions(tCommon)}
      emptyView={emptyView}
    >
      <AssignmentListGrid>
        {ordered.map((assignment) => (
          <AssignmentCard
            key={assignment.id}
            href={`/edu/assignments/${assignment.id}`}
            title={assignment.title}
            badge={
              <Badge
                variant={assignment.status === 'published' ? 'default' : 'secondary'}
                className="shrink-0"
              >
                {assignment.status === 'published' ? t('published') : t('draft')}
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
        ))}
      </AssignmentListGrid>
    </AssignmentListFrame>
  );
}
