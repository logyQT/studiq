'use client';

import type { useTranslations } from 'next-intl';
import { type ReactNode, useState } from 'react';
import { CollectionPageHeader } from '@/components/shared/collection-page-header';
import { NoResultsState } from '@/components/shared/empty-state';
import { PageToolbar } from '@/components/shared/page-toolbar';
import { SortSelect } from '@/components/shared/sort-select';
import type { SortOption } from '@/lib/content-sort-options';
import type { ListEmptyView } from '@/lib/list-empty-view';

interface AssignmentListHeaderProps {
  title: string;
  subtitle: string;
  action?: ReactNode;
}

/** The shared assignment page title row: title and subtitle left, primary action right. */
export function AssignmentListHeader({ title, subtitle, action }: AssignmentListHeaderProps) {
  return (
    <div className="space-y-1">
      <CollectionPageHeader title={title} trailing={action} />
      <p className="text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}

/** Search and sort state for one assignment list, kept on the client. */
export function useAssignmentListState(defaultSort: string) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(defaultSort);

  return {
    search,
    sort,
    onSearchChange: setSearch,
    onSortChange: (sortBy: string, sortOrder: string) => setSort(`${sortBy}:${sortOrder}`),
  };
}

interface AssignmentListToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  clearSearchLabel: string;
  sort: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  sortOptions: SortOption[];
  sortLabel: string;
}

/** The shared second row: the growing search field followed by the sort control. */
export function AssignmentListToolbar({
  search,
  onSearchChange,
  searchPlaceholder,
  clearSearchLabel,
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
    >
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
  sort: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  sortOptions: SortOption[];
  emptyView: ListEmptyView;
  children: ReactNode;
}

/** Toolbar over the list body, with the shared no-results state when a search hid every row. */
export function AssignmentListFrame({
  t,
  search,
  onSearchChange,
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
        sort={sort}
        onSortChange={onSortChange}
        sortOptions={sortOptions}
        sortLabel={t('sort_label')}
      />

      {emptyView.kind === 'no-results' ? (
        <NoResultsState
          query={emptyView.query}
          subject={t('no_results_subject')}
          onClear={() => onSearchChange('')}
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

/** Loading placeholder aligned with the shared growing toolbar. */
export function AssignmentListToolbarSkeleton() {
  return (
    <div className="flex flex-wrap items-center gap-3 max-sm:hidden" aria-hidden>
      <div className="h-9 min-w-0 flex-1 basis-full rounded-md bg-muted animate-pulse lg:basis-0" />
      <div className="h-9 w-48 rounded-md bg-muted animate-pulse" />
    </div>
  );
}
