'use client';

import type { QuestionBank } from '@studiq/server/models/question-bank.model';
import { Card } from '@studiq/ui';
import { useRouter } from 'next/navigation';
import { memo } from 'react';
import {
  CardActionMenu,
  type CardActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { CardFooter } from '@/components/shared/card-footer';
import { CardPanel } from '@/components/shared/card-panel';
import { CardRow } from '@/components/shared/card-row';
import {
  ShareMenuSubmenu,
  SharedGroupAvatars,
  sameShareCardState,
  type CollectionCardBaseProps,
} from '@/components/sharing/share-card-controls';

interface QuestionBankCardProps extends CollectionCardBaseProps {
  bank: QuestionBank;
  basePath: string;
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
    share,
    onStats,
    onDelete,
    onSelect,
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
      shareSubmenu: canUpdate ? (
        <ShareMenuSubmenu
          onOpenShare={share.onOpenShare}
          recentGroups={share.recentGroups}
          sharedGroupIds={bank.groupIds}
          onShareGroup={share.onShareGroup}
          pendingGroupId={share.quickSharingGroupId}
        />
      ) : undefined,
      stats: onStats,
      open: canUpdate
        ? { mode: 'manage', onSelect: () => router.push(bankHref) }
        : { mode: 'view', label: t('view_bank'), onSelect: () => router.push(bankHref) },
      onDelete: canDelete ? onDelete : undefined,
    };

    const sharedAvatars =
      share.sharedGroups.length > 0 ? (
        <SharedGroupAvatars
          targetName={bank.name}
          groups={share.sharedGroups}
          onUnshare={canUpdate ? share.onUnshareGroup : undefined}
          unshareableGroupIds={share.unshareableGroupIds}
        />
      ) : null;

    return (
      <Card
        className={`group cursor-pointer flex flex-col h-full overflow-hidden transition-[box-shadow,border-color] sm:hover:shadow-lg sm:hover:border-primary/40 ${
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
          isSelecting={isSelecting}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          extras={sharedAvatars}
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

          <CardFooter
            count={t('n_questions', { count: bank.question_count })}
            avatars={sharedAvatars}
            open={{
              canUpdate,
              manageLabel: t('common_manage'),
              readLabel: t('view_bank'),
              onOpen: () => router.push(`${basePath}/${bank.id}`),
            }}
          />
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
      prev.bank.visibility === next.bank.visibility &&
      prev.bank.groupIds?.join(',') === next.bank.groupIds?.join(',') &&
      prev.isSelecting === next.isSelecting &&
      prev.isSelected === next.isSelected &&
      prev.canUpdate === next.canUpdate &&
      prev.canDelete === next.canDelete &&
      sameShareCardState(prev.share, next.share) &&
      // A new translator means the locale changed: re-render the copy (#634).
      prev.t === next.t
    );
  },
);
