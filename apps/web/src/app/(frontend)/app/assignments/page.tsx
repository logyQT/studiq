'use client';

import { Card } from '@studiq/ui';
import { ClipboardCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  AssignmentListGrid,
  AssignmentListHeader,
  AssignmentListToolbarSkeleton,
  useAssignmentListState,
} from '@/components/assignments/assignment-list-shell';
import {
  StudentAssignmentList,
  type StudentAssignment,
} from '@/components/assignments/student-assignment-list';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';
import { useApiQuery } from '@/hooks/use-api';
import { useMarkClassStep } from '@/hooks/use-class-steps';
import { studentAssignmentKeys } from '@/lib/query-keys';
import {
  DEFAULT_STUDENT_ASSIGNMENT_SORT,
  DEFAULT_STUDENT_ASSIGNMENT_STATUS,
  parseStudentAssignmentStatus,
  STUDENT_ASSIGNMENT_STATUS_STORAGE_KEY,
} from '@/lib/student-assignment-list';

export default function StudentAssignmentsPage() {
  const t = useTranslations('AppAssignmentsPage');
  useMarkClassStep('assignments');
  const listState = useAssignmentListState(DEFAULT_STUDENT_ASSIGNMENT_SORT, {
    storageKey: STUDENT_ASSIGNMENT_STATUS_STORAGE_KEY,
    defaultValue: DEFAULT_STUDENT_ASSIGNMENT_STATUS,
    parse: parseStudentAssignmentStatus,
  });

  const {
    data: assignments,
    isLoading,
    isError,
    refetch,
  } = useApiQuery<StudentAssignment[]>({
    queryKey: studentAssignmentKeys.all,
    url: '/api/v1/assignments',
  });

  const isEmpty = (assignments?.length ?? 0) === 0;

  return (
    <div className="space-y-6">
      <AssignmentListHeader title={t('title')} />

      <FirstVisitHint id="app_assignments" />

      {isLoading ? (
        <div className="space-y-6" aria-hidden>
          <AssignmentListToolbarSkeleton />
          <div className="space-y-3">
            <div className="h-5 w-28 rounded bg-muted animate-pulse" />
            <AssignmentListGrid>
              {Array.from({ length: 6 }).map((_, i) => (
                <Card key={i} className="h-28 animate-pulse rounded-xl" />
              ))}
            </AssignmentListGrid>
          </div>
        </div>
      ) : isError ? (
        <ErrorState onRetry={() => refetch()} />
      ) : isEmpty ? (
        <EmptyState icon={ClipboardCheck} title={t('empty')} description={t('empty_desc')} />
      ) : (
        <StudentAssignmentList assignments={assignments ?? []} {...listState} />
      )}
    </div>
  );
}
