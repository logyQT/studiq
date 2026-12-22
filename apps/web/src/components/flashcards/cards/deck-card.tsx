'use client';

import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { Badge, Card } from '@studiq/ui';
import { Eye, EyeOff, FileDown } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { memo } from 'react';
import {
  ActionMenuItem,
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

interface DeckCardProps extends CollectionCardBaseProps {
  deck: Deck;
  basePath: string;
  onExport: () => void;
  onToggleSuspend: () => void;
}

export const DeckCard = memo(
  function DeckCardContent({
    deck,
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
    onExport,
    onSelect,
    onToggleSuspend,
  }: DeckCardProps) {
    const router = useRouter();
    const menu: Omit<CardActionMenuProps, 'placement' | 'hidden'> = {
      name: deck.name,
      t,
      onSelect,
      onToggleSelect,
      edit: canUpdate ? onEdit : undefined,
      shareSubmenu: canUpdate ? (
        <ShareMenuSubmenu
          onOpenShare={share.onOpenShare}
          recentGroups={share.recentGroups}
          sharedGroupIds={deck.groupIds}
          onShareGroup={share.onShareGroup}
          pendingGroupId={share.quickSharingGroupId}
        />
      ) : undefined,
      stats: onStats,
      secondary: [
        <ActionMenuItem
          key="suspend"
          icon={deck.suspended ? Eye : EyeOff}
          onSelect={onToggleSuspend}
        >
          {deck.suspended ? t('unsuspend_deck') : t('suspend_deck')}
        </ActionMenuItem>,
        <ActionMenuItem key="export" icon={FileDown} onSelect={onExport}>
          {t('common_export')}
        </ActionMenuItem>,
      ],
      onDelete: canDelete ? onDelete : undefined,
    };

    const sharedAvatars =
      share.sharedGroups.length > 0 ? (
        <SharedGroupAvatars
          targetName={deck.name}
          groups={share.sharedGroups}
          onUnshare={canUpdate ? share.onUnshareGroup : undefined}
          unshareableGroupIds={share.unshareableGroupIds}
        />
      ) : null;

    return (
      <Card
        className={`group cursor-pointer flex flex-col h-full overflow-hidden transition-[box-shadow,border-color] sm:hover:shadow-lg sm:hover:border-primary/40 ${
          isSelected ? 'ring-2 ring-primary border-transparent' : ''
        } ${deck.suspended ? 'opacity-60 saturate-50' : ''} max-sm:py-0 min-w-0 p-0`}
        onClick={() => {
          if (isSelecting) {
            onToggleSelect();
          } else {
            router.push(`${basePath}/${deck.id}`);
          }
        }}
      >
        {/* Mobile: Compact row */}
        <CardRow
          id={deck.id}
          title={deck.name}
          count={t('flashcards_count', { count: deck.flashcard_count })}
          glyph="deck"
          extras={
            <>
              {deck.suspended && (
                <Badge
                  variant="outline"
                  className="text-[11px] font-medium leading-none px-1.5 py-0.5 border-dashed text-muted-foreground"
                >
                  {t('suspended')}
                </Badge>
              )}
              {!canUpdate && (
                <span className="flex items-center text-[11px] text-muted-foreground/60 gap-0.5 font-medium ml-0.5">
                  <Eye className="h-3 w-3" /> {t('common_view')}
                </span>
              )}
              {sharedAvatars}
            </>
          }
          isSelecting={isSelecting}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          menu={<CardActionMenu {...menu} placement="row" hidden={isSelecting} />}
        />

        {/* Desktop: Card grid item */}
        <CardPanel
          id={deck.id}
          title={deck.name}
          glyph="deck"
          isSelecting={isSelecting}
          isSelected={isSelected}
          onToggleSelect={onToggleSelect}
          menu={<CardActionMenu {...menu} placement="hover" hidden={isSelecting} />}
        >
          <div className="mt-3 mb-4 flex-1 space-y-2">
            {deck.suspended && (
              <Badge
                variant="outline"
                className="w-fit font-medium px-2.5 py-0.5 border-dashed text-muted-foreground"
              >
                {t('suspended')}
              </Badge>
            )}
            {deck.description && (
              <p className="text-sm text-muted-foreground/90 leading-relaxed line-clamp-2">
                {deck.description}
              </p>
            )}
          </div>

          <CardFooter
            count={t('flashcards_count', { count: deck.flashcard_count })}
            avatars={sharedAvatars}
            open={{
              canUpdate,
              manageLabel: t('common_manage'),
              readLabel: t('common_view'),
              onOpen: () => router.push(`${basePath}/${deck.id}`),
            }}
          />
        </CardPanel>
      </Card>
    );
  },
  (prev, next) => {
    return (
      prev.deck.id === next.deck.id &&
      prev.deck.flashcard_count === next.deck.flashcard_count &&
      prev.deck.name === next.deck.name &&
      prev.deck.description === next.deck.description &&
      prev.deck.suspended === next.deck.suspended &&
      prev.deck.visibility === next.deck.visibility &&
      prev.deck.groupIds?.join(',') === next.deck.groupIds?.join(',') &&
      prev.canUpdate === next.canUpdate &&
      prev.canDelete === next.canDelete &&
      prev.isSelecting === next.isSelecting &&
      prev.isSelected === next.isSelected &&
      sameShareCardState(prev.share, next.share) &&
      // A new translator means the locale changed: re-render the copy (#634).
      prev.t === next.t
    );
  },
);
