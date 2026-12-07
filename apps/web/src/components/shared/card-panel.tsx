'use client';

import { Checkbox } from '@studiq/ui';
import type { ReactNode } from 'react';
import { CardIcon, type CardGlyph } from '@/components/shared/card-icon';

interface CardPanelProps {
  /** Stable id of the row; it names the icon's gradient element. */
  id: string;
  /** What seeds the icon's gradient; defaults to `id`. */
  seed?: string;
  title: string;
  glyph: CardGlyph;
  isSelecting: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  /** The card's action menu, in the hover corner. */
  menu: ReactNode;
  /** The card's own body: description, badges and footer. */
  children: ReactNode;
}

/**
 * The grid card above `sm`: the selection checkbox, the glyph and name, the
 * hover action menu, and the card's own body below. Deck, topic and bank cards
 * shared this chrome by copy; the menu kit made the copies visible (#1771).
 */
export function CardPanel({
  id,
  seed,
  title,
  glyph,
  isSelecting,
  isSelected,
  onToggleSelect,
  menu,
  children,
}: CardPanelProps) {
  return (
    <div className="hidden sm:flex flex-col flex-1 p-5 relative">
      {isSelecting && (
        <div
          role="presentation"
          className="absolute top-4 right-4 z-10"
          onClick={(event) => event.stopPropagation()}
        >
          <Checkbox
            checked={isSelected}
            onCheckedChange={onToggleSelect}
            className="h-4 w-4 bg-background/80 shadow-sm"
          />
        </div>
      )}

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="shrink-0">
            <CardIcon id={id} seed={seed} glyph={glyph} frame="card" />
          </div>
          <h3 className="text-lg font-bold tracking-tight text-foreground truncate min-w-0">
            {title}
          </h3>
        </div>
        {menu}
      </div>

      {children}
    </div>
  );
}
