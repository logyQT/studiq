'use client';

import { Badge } from '@studiq/ui';

/** The two badge sizes a card uses: the mobile row and the desktop grid item. */
const BADGE_CLASS = {
  row: 'text-[11px] font-medium leading-none px-1.5 py-0.5 text-muted-foreground',
  card: 'max-w-full truncate font-medium px-2.5 py-0.5 text-muted-foreground',
} as const;

interface GroupNameBadgesProps {
  names?: string[];
  size: keyof typeof BADGE_CLASS;
}

/** The groups a card is shared with, one outlined badge per name. */
export function GroupNameBadges({ names, size }: GroupNameBadgesProps) {
  if (!names?.length) return null;

  return (
    <>
      {names.map((name) => (
        <Badge key={name} variant="outline" className={BADGE_CLASS[size]}>
          {name}
        </Badge>
      ))}
    </>
  );
}
