'use client';

import { ChartColumn, FileUp } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import {
  ActionMenu,
  ActionMenuItem,
  ActionMenuUnavailableItem,
} from '@/components/shared/action-menu/action-menu';
import { cn } from '@/lib/utils';

interface CollectionTitleMenuProps {
  title: string;
  t: ReturnType<typeof useTranslations>;
  /** Present on collections whose import flow exists. */
  onImport?: () => void;
  /** `toolbar` matches the width, height, border and surface of the toolbar controls. */
  placement?: 'title' | 'toolbar';
  /** Extra trigger classes, for example visibility at one breakpoint. */
  className?: string;
}

const TOOLBAR_TRIGGER_CLASS =
  'h-9 w-9 border border-input bg-card text-muted-foreground shadow-xs hover:bg-card hover:text-foreground dark:bg-card dark:hover:bg-card';

/** The title-adjacent menu: collection stats placeholder, plus import when available. */
export function CollectionTitleMenu({
  title,
  t,
  onImport,
  placement = 'title',
  className,
}: CollectionTitleMenuProps) {
  return (
    <ActionMenu
      t={t}
      className={cn(placement === 'toolbar' && TOOLBAR_TRIGGER_CLASS, className)}
      srLabel={{ k: 'collection_actions_for', values: { name: title } }}
      actions={
        <>
          <ActionMenuUnavailableItem icon={ChartColumn} reason={t('common_stats_coming_soon')}>
            {t('common_stats')}
          </ActionMenuUnavailableItem>
          {onImport && (
            <ActionMenuItem icon={FileUp} onSelect={onImport}>
              {t('common_import')}
            </ActionMenuItem>
          )}
        </>
      }
    />
  );
}
