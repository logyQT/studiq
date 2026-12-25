'use client';

import type { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { AssignmentStatusFilter } from '@/components/assignments/assignment-status-filter';
import { CollectionPageHeader } from '@/components/shared/collection-page-header';
import { NoResultsState } from '@/components/shared/empty-state';
import { PageToolbar } from '@/components/shared/page-toolbar';
import { SortSelect } from '@/components/shared/sort-select';
import { usePersistedState } from '@/hooks/use-persisted-state';
import type { SortOption } from '@/lib/content-sort-options';
import type { ListEmptyView } from '@/lib/list-empty-view';
import type { AssignmentStatusOption } from '@/lib/student-assignment-list';

interface AssignmentListHeaderProps {
  title: string;
  action?: ReactNode;
}

/** The shared assignment page title row: title left, primary action right. */
export function AssignmentListHeader({ title, action }: AssignmentListHeaderProps) {
  return <CollectionPageHeader title={title} trailing={action} />;
}

interface AssignmentStatusStateOptions<TStatus extends string> {
  storageKey: string;
  defaultValue: TStatus;
  parse: (value: unknown) => TStatus;
}

/** Search, sort and persisted status state for one assignment list, kept on the client. */
export function useAssignmentListState<TStatus extends string>(
  defaultSort: string,
  statusOptions: AssignmentStatusStateOptions<TStatus>,
) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(defaultSort);
  const [status, setStatus] = usePersistedState<TStatus>(
    statusOptions.storageKey,
    statusOptions.defaultValue,
    statusOptions.parse,
  );

  return {
    search,
    sort,
    status,
    onSearchChange: setSearch,
    onSortChange: (sortBy: string, sortOrder: string) => setSort(`${sortBy}:${sortOrder}`),
    onStatusChange: (value: string) => setStatus(statusOptions.parse(value)),
  };
}

interface AssignmentListToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  clearSearchLabel: string;
  status: string;
  onStatusChange: (value: string) => void;
  statusOptions: AssignmentStatusOption[];
  statusLabel: string;
  sort: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  sortOptions: SortOption[];
  sortLabel: string;
}

/** The shared second row: the growing search field, the status filter and the sort control. */
export function AssignmentListToolbar({
  search,
  onSearchChange,
  searchPlaceholder,
  clearSearchLabel,
  status,
  onStatusChange,
  statusOptions,
  statusLabel,
  sort,
  onSortChange,
  sortOptions,
  sortLabel,
}: AssignmentListToolbarProps) {
  const [sortBy = '', sortOrder = ''] = sort.split(':');

  return (
    <PageToolbar
      search={{
        value: search,
        onChange: onSearchChange,
        placeholder: searchPlaceholder,
        ariaLabel: searchPlaceholder,
        clearLabel: clearSearchLabel,
      }}
      growSearch
      alwaysVisible
    >
      <AssignmentStatusFilter
        value={status}
        onChange={onStatusChange}
        options={statusOptions}
        ariaLabel={statusLabel}
      />
      <SortSelect
        sortBy={sortBy}
        sortOrder={sortOrder}
        onChange={onSortChange}
        options={sortOptions}
        triggerClassName="w-48 truncate"
        ariaLabel={sortLabel}
      />
    </PageToolbar>
  );
}

interface AssignmentListFrameProps {
  t: ReturnType<typeof useTranslations>;
  search: string;
  onSearchChange: (value: string) => void;
  status: string;
  onStatusChange: (value: string) => void;
  statusOptions: AssignmentStatusOption[];
  statusLabel: string;
  onClearFilters: () => void;
  sort: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  sortOptions: SortOption[];
  emptyView: ListEmptyView;
  children: ReactNode;
}

/** Toolbar over the list body, with the shared no-results state when a filter hid every row. */
export function AssignmentListFrame({
  t,
  search,
  onSearchChange,
  status,
  onStatusChange,
  statusOptions,
  statusLabel,
  onClearFilters,
  sort,
  onSortChange,
  sortOptions,
  emptyView,
  children,
}: AssignmentListFrameProps) {
  return (
    <div className="space-y-6">
      <AssignmentListToolbar
        search={search}
        onSearchChange={onSearchChange}
        searchPlaceholder={t('search_placeholder')}
        clearSearchLabel={t('clear_search')}
        status={status}
        onStatusChange={onStatusChange}
        statusOptions={statusOptions}
        statusLabel={statusLabel}
        sort={sort}
        onSortChange={onSortChange}
        sortOptions={sortOptions}
        sortLabel={t('sort_label')}
      />

      {emptyView.kind === 'no-results' ? (
        <NoResultsState
          query={emptyView.query}
          subject={t('no_results_subject')}
          onClear={onClearFilters}
        />
      ) : (
        children
      )}
    </div>
  );
}

/** The one responsive grid both assignment lists render their cards in. */
export function AssignmentListGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

/** Loading placeholder aligned with the visible toolbar controls. */
export function AssignmentListToolbarSkeleton() {
  return (
    <div className="flex flex-wrap items-center gap-3" aria-hidden>
      <div className="h-9 min-w-0 flex-1 basis-full rounded-md bg-muted animate-pulse lg:basis-0" />
      <div className="h-9 w-32 rounded-md bg-muted animate-pulse" />
      <div className="h-9 w-48 rounded-md bg-muted animate-pulse" />
    </div>
  );
}
