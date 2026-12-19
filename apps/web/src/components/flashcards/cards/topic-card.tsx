'use client';

import type { Topic } from '@studiq/server/models/topic.model';
import { Badge, Button, Card } from '@studiq/ui';
import { Eye } from 'lucide-react';
import type { useTranslations } from 'next-intl';
import {
  CardActionMenu,
  type CardActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { CardPanel } from '@/components/shared/card-panel';
import { CardRow } from '@/components/shared/card-row';

interface TopicCardProps {
  topic: Topic;
  isSelected: boolean;
  isSelecting: boolean;
  onView: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleSelect: () => void;
  /** Enter selection mode; the menu also selects this card. */
  onSelect: () => void;
  canUpdate: boolean;
  canDelete: boolean;
  t: ReturnType<typeof useTranslations>;
}

export function TopicCard({
  topic,
  isSelected,
  isSelecting,
  onView,
  onEdit,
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
    onDelete: canDelete ? onDelete : undefined,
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
        id={topic.id}
        seed={topic.name}
        title={topic.name}
        count={t('flashcards_count', { count: topic.flashcard_count })}
        glyph="topic"
        isSelecting={isSelecting}
        isSelected={isSelected}
        onToggleSelect={onToggleSelect}
        menu={<CardActionMenu {...menu} placement="row" hidden={isSelecting} />}
      />

      {/* Desktop: Card grid item */}
      <CardPanel
        id={topic.id}
        seed={topic.name}
        title={topic.name}
        glyph="topic"
        isSelecting={isSelecting}
        isSelected={isSelected}
        onToggleSelect={onToggleSelect}
        menu={<CardActionMenu {...menu} placement="hover" hidden={isSelecting} />}
      >
        <div className="flex-1" />

        <div className="mt-auto flex items-center justify-between pt-1">
          <Badge
            variant="secondary"
            className="bg-secondary/50 text-secondary-foreground hover:bg-secondary/70 border-transparent shadow-none font-medium px-2.5 py-0.5"
          >
            {t('flashcards_count', { count: topic.flashcard_count })}
          </Badge>

          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5 text-primary hover:text-primary hover:bg-primary/10 font-semibold px-2 -mr-2 transition-colors"
            onClick={(event) => {
              event.stopPropagation();
              onView();
            }}
          >
            {t('view_flashcards')}
            <Eye className="h-4 w-4" />
          </Button>
        </div>
      </CardPanel>
    </Card>
  );
}
