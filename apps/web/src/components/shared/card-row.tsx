'use client';

import { Badge, Checkbox } from '@studiq/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { CardIcon, type CardGlyph } from '@/components/shared/card-icon';

interface CardRowProps {
  /** Stable id of the row; it names the icon's gradient element. */
  id: string;
  /** What seeds the icon's gradient; defaults to `id`. */
  seed?: string;
  title: string;
  /** The row's count, already translated by the card; omitted when stats holds it. */
  count?: ReactNode;
  glyph: CardGlyph;
  /** Extra state badges: suspension, a read-only hint. */
  extras?: ReactNode;
  isSelecting: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  /** The card's action menu, placed at the row's end. */
  menu: ReactNode;
  /**
   * The row's own page below `sm`, where `CardOpenButton` is hidden. A real link
   * keeps the open control focusable for a keyboard or screen-reader user; the
   * card body's click is not enough (#1844).
   */
  openHref?: string;
}

/**
 * The compact row a grid card shows below `sm`: glyph, name, count and badges,
 * the selection checkbox in place of the menu, and the action menu itself.
 * The deck, topic and bank cards had drifted into three copies of this row
 * (#1771); the menu kit made the copies visible.
 */
export function CardRow({
  id,
  seed,
  title,
  count,
  glyph,
  extras,
  isSelecting,
  isSelected,
  onToggleSelect,
  menu,
  openHref,
}: CardRowProps) {
  const body = (
    <>
      <div className="relative shrink-0">
        <CardIcon id={id} seed={seed} glyph={glyph} frame="row" />
      </div>
      <div className="min-w-0 flex-1 space-y-0.5">
        <h3 className="text-[15px] font-bold tracking-tight text-foreground truncate">{title}</h3>
        {(count || extras) && (
          <div className="flex items-center gap-1.5 text-muted-foreground/80">
            {count && (
              <Badge
                variant="secondary"
                className="bg-secondary/40 text-secondary-foreground hover:bg-secondary/40 border-transparent text-[11px] font-medium leading-none px-1.5 py-0.5 shadow-none"
              >
                {count}
              </Badge>
            )}
            {extras}
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="relative flex items-center justify-between gap-3 p-3.5 sm:hidden max-w-[calc(100vw-2rem)]">
      {isSelecting && (
        <div
          role="presentation"
          className="absolute top-4 right-4 z-10"
          onClick={(event) => event.stopPropagation()}
        >
          <Checkbox
            checked={isSelected}
            onCheckedChange={onToggleSelect}
            className="h-4 w-4 bg-background/90 border-muted-foreground/40 shadow-sm"
          />
        </div>
      )}
      {openHref ? (
        <Link
          href={openHref}
          aria-label={title}
          onClick={(event) => event.stopPropagation()}
          className="flex items-center gap-3 min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {body}
        </Link>
      ) : (
        <div className="flex items-center gap-3 min-w-0 flex-1">{body}</div>
      )}

      {menu}
    </div>
  );
}
