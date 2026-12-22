'use client';

import type { Topic } from '@studiq/server/models/topic.model';
import { Button, Card } from '@studiq/ui';
import { Eye } from 'lucide-react';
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
  type CollectionCardBaseProps,
} from '@/components/sharing/share-card-controls';

interface TopicCardProps extends CollectionCardBaseProps {
  topic: Topic;
  onView: () => void;
}

export function TopicCard({
  topic,
  isSelected,
  isSelecting,
  onView,
  onEdit,
  share,
  onStats,
  onDelete,
  onToggleSelect,
  onSelect,
  canUpdate,
  canDelete,
  t,
}: TopicCardProps) {
  const menu: Omit<CardActionMenuProps, 'placement' | 'hidden'> = {
    name: topic.name,
    t,
    onSelect,
    onToggleSelect,
    selectKey: 'select_topics',
    edit: canUpdate ? onEdit : undefined,
    shareSubmenu: canUpdate ? (
      <ShareMenuSubmenu
        onOpenShare={share.onOpenShare}
        recentGroups={share.recentGroups}
        sharedGroupIds={topic.groupIds}
        onShareGroup={share.onShareGroup}
        pendingGroupId={share.quickSharingGroupId}
      />
    ) : undefined,
    stats: onStats,
    onDelete: canDelete ? onDelete : undefined,
  };

  const sharedAvatars =
    share.sharedGroups.length > 0 ? (
      <SharedGroupAvatars
        targetName={topic.name}
        groups={share.sharedGroups}
        onUnshare={canUpdate ? share.onUnshareGroup : undefined}
        unshareableGroupIds={share.unshareableGroupIds}
      />
    ) : null;

  const cardChrome = {
    id: topic.id,
    seed: topic.name,
    title: topic.name,
    glyph: 'topic' as const,
    isSelecting,
    isSelected,
    onToggleSelect,
  };

  return (
    <Card
      className={`group cursor-pointer flex flex-col h-full overflow-hidden transition-[box-shadow,border-color] sm:hover:shadow-lg sm:hover:border-primary/40 ${
        isSelected ? 'ring-2 ring-primary border-transparent' : ''
      } max-sm:py-0 min-w-0 p-0`}
      onClick={() => {
        if (isSelecting) {
          onToggleSelect();
        } else {
          onView();
        }
      }}
    >
      {/* Mobile: Compact row */}
      <CardRow
        {...cardChrome}
        count={t('flashcards_count', { count: topic.flashcard_count })}
        extras={sharedAvatars}
        menu={<CardActionMenu {...menu} placement="row" hidden={isSelecting} />}
      />

      {/* Desktop: Card grid item */}
      <CardPanel
        {...cardChrome}
        menu={<CardActionMenu {...menu} placement="hover" hidden={isSelecting} />}
      >
        <div className="flex-1" />

        <CardFooter
          count={t('flashcards_count', { count: topic.flashcard_count })}
          avatars={sharedAvatars}
          action={
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto shrink-0 gap-1.5 text-primary hover:text-primary hover:bg-primary/10 font-semibold px-2 -mr-2 transition-colors"
              onClick={(event) => {
                event.stopPropagation();
                onView();
              }}
            >
              {t('view_flashcards')}
              <Eye className="h-4 w-4" />
            </Button>
          }
        />
      </CardPanel>
    </Card>
  );
}
