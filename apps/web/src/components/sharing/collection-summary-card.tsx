import type { ReactNode } from 'react';
import { CardIcon, type CardGlyph } from '@/components/shared/card-icon';

interface CollectionSummaryCardProps {
  iconId: string;
  seed: string;
  glyph: CardGlyph;
  name: string;
  subtitle: ReactNode;
  trailing?: ReactNode;
}

/** The item header shared by the Share and Stats surfaces. */
export function CollectionSummaryCard({
  iconId,
  seed,
  glyph,
  name,
  subtitle,
  trailing,
}: CollectionSummaryCardProps) {
  return (
    <div className="flex items-center gap-3 rounded-xl border bg-muted/25 p-4">
      <CardIcon id={iconId} seed={seed} glyph={glyph} frame="card" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold tracking-tight text-foreground">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      </div>
      {trailing}
    </div>
  );
}
