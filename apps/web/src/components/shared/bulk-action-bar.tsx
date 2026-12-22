'use client';

import { Button } from '@studiq/ui';
import { CheckCheck, X } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { SrLabel } from '@/components/shared/sr-label';

interface BulkActionBarProps {
  /** The list's translator, so the select-all copy comes from that collection's namespace. */
  t: ReturnType<typeof useTranslations>;
  /** True while the list is in selection mode; the bar is hidden otherwise. */
  active: boolean;
  /** Rows currently selected. */
  selectedCount: number;
  /** Rows the list currently shows; "select all" covers these. */
  total: number;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onClearSelection: () => void;
  children?: ReactNode;
}

export function BulkActionBar({
  t,
  active,
  selectedCount,
  total,
  onSelectAll,
  onDeselectAll,
  onClearSelection,
  children,
}: BulkActionBarProps) {
  if (!active) return null;
  const allSelected = total > 0 && selectedCount === total;

  return (
    <div className="pointer-events-auto w-full border-t bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/60">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={allSelected ? onDeselectAll : onSelectAll}>
            <CheckCheck className="mr-1.5 h-4 w-4" />
            {allSelected ? t('deselect_all') : t('select_all')}
          </Button>
          <span className="text-sm text-muted-foreground">
            {t('n_selected', { count: selectedCount })}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedCount > 0 && children}
          <Button variant="ghost" size="icon-sm" onClick={onClearSelection}>
            <X className="h-4 w-4" />
            <SrLabel k="clear_selection" />
          </Button>
        </div>
      </div>
    </div>
  );
}
