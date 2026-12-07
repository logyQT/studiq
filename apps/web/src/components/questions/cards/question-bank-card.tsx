'use client';

import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import { Badge, Card } from '@studiq/ui';
import { useRouter } from 'next/navigation';
import type { useTranslations } from 'next-intl';
import { memo } from 'react';
import {
  CardActionMenu,
  type CardActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { CardOpenButton } from '@/components/shared/card-open-button';
import { CardPanel } from '@/components/shared/card-panel';
import { CardRow } from '@/components/shared/card-row';
import { GroupNameBadges } from '@/components/shared/group-name-badges';

interface QuestionBankCardProps {
  bank: QuestionBank;
  isSelecting: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  basePath: string;
  t: ReturnType<typeof useTranslations>;
  canUpdate: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onSelect: () => void;
  groupNames?: string[];
}

export const QuestionBankCard = memo(
  function QuestionBankCardContent({
    bank,
    isSelecting,
    isSelected,
    onToggleSelect,
    basePath,
    t,
    canUpdate,
    canDelete,
    onEdit,
    onDelete,
    onSelect,
    groupNames,
  }: QuestionBankCardProps) {
    const router = useRouter();
    const bankHref = `${basePath}/${bank.id}`;
    const menu: Omit<CardActionMenuProps, 'placement' | 'hidden'> = {
      name: bank.name,
      t,
      onSelect,
      onToggleSelect,
      selectKey: 'select_banks',
      edit: canUpdate ? onEdit : undefined,
      open: canUpdate
        ? { mode: 'manage', onSelect: () => router.push(bankHref) }
        : { mode: 'view', label: t('view_bank'), onSelect: () => router.push(bankHref) },
      onDelete: canDelete ? onDelete : undefined,
    };

    return (
      <Card
        className={`group cursor-pointer flex flex-col h-full overflow-hidden transition-all duration-300 ease-out sm:hover:-translate-y-1 sm:hover:shadow-lg sm:hover:border-primary/40 ${
          isSelected ? 'ring-2 ring-primary border-transparent' : ''
        } max-sm:py-0 min-w-0 p-0`}
        onClick={() => {
          if (isSelecting) {
            onToggleSelect();
          } else {
            router.push(bankHref);
          }
        }}
      >
        {/* Mobile: Compact row */}
        <CardRow
          id={bank.id}
          title={bank.name}
          count={t('n_questions', { count: bank.question_count })}
          glyph="bank"
          extras={<GroupNameBadges names={groupNames} size="row" />}
          isSelecting={isSelecting}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          menu={<CardActionMenu {...menu} placement="row" hidden={isSelecting} />}
        />

        {/* Desktop: Card grid item */}
        <CardPanel
          id={bank.id}
          title={bank.name}
          glyph="bank"
          isSelecting={isSelecting}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          menu={<CardActionMenu {...menu} placement="hover" hidden={isSelecting} />}
        >
          <div className="mt-3 mb-4 flex-1">
            {bank.description && (
              <p className="text-sm text-muted-foreground/90 leading-relaxed line-clamp-2">
                {bank.description}
              </p>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex min-w-0 items-center gap-2">
              <Badge
                variant="secondary"
                className="bg-secondary/50 text-secondary-foreground hover:bg-secondary/70 border-transparent shadow-none font-medium px-2.5 py-0.5"
              >
                {t('n_questions', { count: bank.question_count })}
              </Badge>
              <GroupNameBadges names={groupNames} size="card" />
            </div>

            <CardOpenButton
              canUpdate={canUpdate}
              manageLabel={t('common_manage')}
              readLabel={t('view_bank')}
              onOpen={() => router.push(`${basePath}/${bank.id}`)}
            />
          </div>
        </CardPanel>
      </Card>
    );
  },
  (prev, next) => {
    return (
      prev.bank.id === next.bank.id &&
      prev.bank.question_count === next.bank.question_count &&
      prev.bank.name === next.bank.name &&
      prev.bank.description === next.bank.description &&
      prev.isSelecting === next.isSelecting &&
      prev.isSelected === next.isSelected &&
      prev.canUpdate === next.canUpdate &&
      prev.canDelete === next.canDelete &&
      prev.groupNames?.join(',') === next.groupNames?.join(',') &&
      // A new translator means the locale changed: re-render the copy (#634).
      prev.t === next.t
    );
  },
);
