'use client';

import {
  Button,
  Card,
  IconButton,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  UserAvatar,
} from '@studiq/ui';
import { ArrowUpRight, MessageSquare, MessageSquareWarning } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { ReportStatusBadge } from '@/components/question-reports/report-status-badge';
import { ReportsToolbar } from '@/components/question-reports/reports-toolbar';
import { useAuth } from '@/components/providers/AuthProvider';
import { EmptyState, NoResultsState } from '@/components/shared/empty-state';
import { FOCUS_RING } from '@/components/shared/focus-ring';
import { useCursorPagination } from '@/hooks/use-cursor-pagination';
import { useDebounce } from '@/hooks/use-debounce';
import { useInfiniteScroll } from '@/hooks/use-infinite-scroll';
import type { ReportRow } from '@/components/question-reports/report-types';
import { usePersistedState } from '@/hooks/use-persisted-state';
import { formatDate } from '@/lib/datetime';
import { resolveListEmptyView } from '@/lib/list-empty-view';
import { questionReportKeys } from '@/lib/query-keys';
import { reportTargetHref } from '@/lib/report-target-link';

const STATUS_FILTERS = ['all', 'open', 'resolved'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

const SORT_OPTIONS = ['updated_at:desc', 'created_at:desc', 'created_at:asc'] as const;
type SortOption = (typeof SORT_OPTIONS)[number];

function parseStatusFilter(value: unknown): StatusFilter {
  return STATUS_FILTERS.find((status) => status === value) ?? 'open';
}

function parseSortOption(value: unknown): SortOption {
  return SORT_OPTIONS.find((sort) => sort === value) ?? 'updated_at:desc';
}

const COLUMN_COUNT = 5;

function SkeletonRows({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <TableRow key={i} aria-hidden="true">
          <TableCell className="pl-4">
            <div className="flex items-center gap-3">
              <Skeleton className="h-8 w-8 rounded-full shrink-0" />
              <Skeleton className="h-4 w-28" />
            </div>
          </TableCell>
          <TableCell>
            <Skeleton className="h-4 w-full max-w-md" />
          </TableCell>
          <TableCell>
            <Skeleton className="h-5 w-16 rounded-full" />
          </TableCell>
          <TableCell>
            <Skeleton className="h-4 w-20" />
          </TableCell>
          <TableCell className="pr-4">
            <div className="flex justify-end gap-1">
              <Skeleton className="size-8 rounded-md" />
              <Skeleton className="size-8 rounded-md" />
            </div>
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

export function ReportsListScreen({ basePath }: { basePath: string }) {
  const t = useTranslations('QuestionReports');
  const locale = useLocale();
  const { user } = useAuth();

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);
  const [status, setStatus] = usePersistedState<StatusFilter>(
    'question_reports_status_v2',
    'open',
    parseStatusFilter,
  );
  const [sort, setSort] = usePersistedState<SortOption>(
    'question_reports_sort',
    'updated_at:desc',
    parseSortOption,
  );
  const [sortBy, sortOrder] = sort.split(':');

  const query = debouncedSearch.trim();
  const filters = {
    q: query || undefined,
    status: status !== 'all' ? status : undefined,
    sortBy,
    sortOrder,
  };

  const {
    items: reports,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isError,
    refetch,
  } = useCursorPagination<ReportRow>({
    queryKey: questionReportKeys.list(filters),
    url: '/api/v1/question-reports',
    filters,
    limit: 24,
  });

  const loadMoreRef = useInfiniteScroll({ hasNextPage, isFetchingNextPage, fetchNextPage });

  // One rule for every list (#666): a search or status filter that hid every row names
  // itself and offers a reset. The rows answer the debounced search, so the empty view is
  // judged by it, not by the text still in the box. `open` is the default view, so only
  // `resolved` counts as an active filter.
  const emptyView = resolveListEmptyView({
    visibleCount: reports.length,
    query,
    activeFilters: status === 'resolved' ? 1 : 0,
  });

  function clearFilters() {
    setSearchInput('');
    setStatus('open');
  }

  return (
    <div className="space-y-6">
      <ReportsToolbar
        searchInput={searchInput}
        onSearchChange={setSearchInput}
        status={status}
        onStatusChange={(value) => setStatus(parseStatusFilter(value))}
        sort={sort}
        onSortChange={(nextSortBy, nextSortOrder) =>
          setSort(parseSortOption(`${nextSortBy}:${nextSortOrder}`))
        }
        t={t}
      />

      <Card className="p-0 gap-0">
        <Table
          aria-label={t('table_label')}
          className="min-w-[640px]"
          containerClassName={FOCUS_RING}
          containerProps={{ tabIndex: 0, role: 'region', 'aria-label': t('table_label') }}
        >
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-[22%] min-w-40 pl-4">
                {t('col_reporter')}
              </TableHead>
              <TableHead scope="col" className="min-w-64">
                {t('col_problem')}
              </TableHead>
              <TableHead scope="col" className="w-28">
                {t('col_status')}
              </TableHead>
              <TableHead scope="col" className="w-32">
                {t('col_date')}
              </TableHead>
              <TableHead scope="col" className="w-24 pr-4 text-right">
                {t('col_actions')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isError ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="py-12 text-center whitespace-normal">
                  <div role="alert" className="flex flex-col items-center gap-3">
                    <MessageSquareWarning
                      className="h-8 w-8 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <p className="font-medium">{t('load_error')}</p>
                    <Button variant="outline" size="sm" onClick={() => refetch()}>
                      {t('retry')}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : isLoading ? (
              <SkeletonRows count={6} />
            ) : emptyView.kind === 'no-results' ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="p-0 whitespace-normal">
                  <NoResultsState
                    query={emptyView.query}
                    subject={t('no_results_subject')}
                    onClear={clearFilters}
                    compact
                  />
                </TableCell>
              </TableRow>
            ) : emptyView.kind === 'collection-empty' ? (
              <TableRow>
                <TableCell colSpan={COLUMN_COUNT} className="p-0 whitespace-normal">
                  <EmptyState
                    icon={MessageSquareWarning}
                    title={t('empty_title')}
                    description={t('empty_description')}
                    compact
                  />
                </TableCell>
              </TableRow>
            ) : (
              <>
                {reports.map((report) => {
                  const isReporter = report.reported_by === user?.id;
                  const counterpart = isReporter ? report.teacher : report.reporter;
                  const targetHref = reportTargetHref(basePath, report);

                  return (
                    <TableRow
                      key={report.id}
                      className={report.isUnread ? 'bg-muted/30' : undefined}
                    >
                      <TableCell className="pl-4 max-w-64">
                        <div className="flex items-center gap-3 min-w-0">
                          <UserAvatar
                            name={counterpart?.full_name}
                            email={counterpart?.email}
                            size={32}
                          />
                          <span className="font-medium text-sm truncate">
                            {counterpart?.full_name || counterpart?.email}
                          </span>
                          {report.isUnread && (
                            <>
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-full bg-red-500 shrink-0"
                              />
                              <span className="sr-only">{t('unread')}</span>
                            </>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-normal min-w-64 max-w-md">
                        <p className="line-clamp-2 wrap-anywhere text-sm text-muted-foreground">
                          {report.question?.content ??
                            (report.group
                              ? t('report_target_group', { name: report.group.name })
                              : '')}
                        </p>
                      </TableCell>
                      <TableCell className="w-28">
                        <ReportStatusBadge status={report.status} />
                      </TableCell>
                      <TableCell className="w-32">
                        <span className="text-xs text-muted-foreground">
                          <time dateTime={report.updated_at}>
                            {formatDate(report.updated_at, locale)}
                          </time>
                          <span className="sr-only"> · {t('last_activity')}</span>
                        </span>
                      </TableCell>
                      <TableCell className="w-24 pr-4 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {targetHref ? (
                            <IconButton asChild size="icon-sm" label={t('open_reported_object')}>
                              <Link href={targetHref}>
                                <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                              </Link>
                            </IconButton>
                          ) : (
                            <IconButton
                              size="icon-sm"
                              label={t('reported_object_unavailable')}
                              disabled
                            >
                              <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                            </IconButton>
                          )}
                          <IconButton asChild size="icon-sm" label={t('show_conversation')}>
                            <Link href={`${basePath}/reports/${report.id}`}>
                              <MessageSquare className="h-4 w-4" aria-hidden="true" />
                            </Link>
                          </IconButton>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {isFetchingNextPage && <SkeletonRows count={2} />}
              </>
            )}
          </TableBody>
        </Table>
      </Card>

      <div ref={loadMoreRef} aria-hidden="true" className="h-px" />
    </div>
  );
}
