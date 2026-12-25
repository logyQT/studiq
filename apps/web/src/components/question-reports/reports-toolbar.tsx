'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@studiq/ui';
import type { useTranslations } from 'next-intl';
import { PageToolbar } from '@/components/shared/page-toolbar';
import { SortSelect } from '@/components/shared/sort-select';

interface ReportsToolbarProps {
  searchInput: string;
  onSearchChange: (value: string) => void;
  status: string;
  onStatusChange: (value: string) => void;
  sort: string;
  onSortChange: (sortBy: string, sortOrder: string) => void;
  t: ReturnType<typeof useTranslations>;
}

export function ReportsToolbar({
  searchInput,
  onSearchChange,
  status,
  onStatusChange,
  sort,
  onSortChange,
  t,
}: ReportsToolbarProps) {
  const [sortBy = '', sortOrder = ''] = sort.split(':');
  const sortOptions = [
    { value: 'updated_at:desc', label: t('sort_last_activity') },
    { value: 'created_at:desc', label: t('sort_newest') },
    { value: 'created_at:asc', label: t('sort_oldest') },
  ];

  return (
    <PageToolbar
      alwaysVisible
      growSearch
      search={{
        value: searchInput,
        onChange: onSearchChange,
        placeholder: t('search_placeholder'),
        ariaLabel: t('search_placeholder'),
        clearLabel: t('clear_search'),
      }}
    >
      <Select value={status} onValueChange={onStatusChange}>
        <SelectTrigger className="w-36 truncate" aria-label={t('status_label')}>
          <SelectValue placeholder={t('status_label')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t('common_all')}</SelectItem>
          <SelectItem value="open">{t('status_open')}</SelectItem>
          <SelectItem value="resolved">{t('status_resolved')}</SelectItem>
        </SelectContent>
      </Select>
      <SortSelect
        sortBy={sortBy}
        sortOrder={sortOrder}
        onChange={onSortChange}
        options={sortOptions}
        triggerClassName="w-48 truncate"
        ariaLabel={t('sort_label')}
      />
    </PageToolbar>
  );
}
