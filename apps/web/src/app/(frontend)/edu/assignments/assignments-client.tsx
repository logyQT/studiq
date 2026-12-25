'use client';

import { Button, Card, CardContent, CardHeader } from '@studiq/ui';
import { FileText, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  AssignmentListHeader,
  AssignmentListToolbarSkeleton,
  useAssignmentListState,
} from '@/components/assignments/assignment-list-shell';
import {
  TeacherAssignmentList,
  type TeacherAssignment,
} from '@/components/assignments/teacher-assignment-list';
import { EmptyState, ErrorState } from '@/components/shared/empty-state';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';
import { useApiQuery } from '@/hooks/use-api';
import { assignmentKeys } from '@/lib/query-keys';
import {
  DEFAULT_TEACHER_ASSIGNMENT_SORT,
  DEFAULT_TEACHER_ASSIGNMENT_STATUS,
  parseTeacherAssignmentStatus,
  TEACHER_ASSIGNMENT_STATUS_STORAGE_KEY,
} from '@/lib/student-assignment-list';

export default function EduAssignmentsClient() {
  const t = useTranslations('EduAssignmentsPage');
  const listState = useAssignmentListState(DEFAULT_TEACHER_ASSIGNMENT_SORT, {
    storageKey: TEACHER_ASSIGNMENT_STATUS_STORAGE_KEY,
    defaultValue: DEFAULT_TEACHER_ASSIGNMENT_STATUS,
    parse: parseTeacherAssignmentStatus,
  });

  const {
    data: assignments,
    isLoading,
    isError,
    refetch,
  } = useApiQuery<TeacherAssignment[]>({
    queryKey: assignmentKeys.all,
    url: '/api/v1/teacher/assignments',
  });

  const isEmpty = (assignments?.length ?? 0) === 0;

  return (
    <div className="space-y-6">
      <AssignmentListHeader
        title={t('title')}
        action={
          <Button asChild>
            <Link href="/edu/assignments/new">
              <Plus className="h-4 w-4 mr-1.5" />
              {t('new_assignment')}
            </Link>
          </Button>
        }
      />

      <FirstVisitHint id="edu_assignments" />

      {isLoading ? (
        <div className="space-y-6" aria-hidden>
          <AssignmentListToolbarSkeleton />
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Card key={i} className="animate-pulse">
                <CardHeader className="pb-2">
                  <div className="h-5 w-3/4 rounded bg-muted" />
                  <div className="h-3 w-1/2 rounded bg-muted mt-2" />
                </CardHeader>
                <CardContent>
                  <div className="h-3 w-full rounded bg-muted" />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      ) : isError ? (
        <ErrorState onRetry={() => refetch()} />
      ) : isEmpty ? (
        <EmptyState
          icon={FileText}
          title={t('empty')}
          description={t('empty_desc')}
          action={
            <Button asChild>
              <Link href="/edu/assignments/new">
                <Plus className="h-4 w-4 mr-1.5" />
                {t('new_assignment')}
              </Link>
            </Button>
          }
        />
      ) : (
        <TeacherAssignmentList assignments={assignments ?? []} {...listState} />
      )}
    </div>
  );
}
