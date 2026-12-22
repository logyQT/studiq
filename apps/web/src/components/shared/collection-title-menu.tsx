'use client';

import { ChartColumn, FileUp } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import {
  ActionMenu,
  ActionMenuItem,
  ActionMenuUnavailableItem,
} from '@/components/shared/action-menu/action-menu';

interface CollectionTitleMenuProps {
  title: string;
  t: ReturnType<typeof useTranslations>;
  /** Present on collections whose import flow exists. */
  onImport?: () => void;
  /** Extra trigger classes, for example matching the toolbar controls. */
  className?: string;
}

/** The title-adjacent menu: collection stats placeholder, plus import when available. */
export function CollectionTitleMenu({ title, t, onImport, className }: CollectionTitleMenuProps) {
  return (
    <ActionMenu
      t={t}
      className={className}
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
