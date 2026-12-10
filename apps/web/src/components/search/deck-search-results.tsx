'use client';

import type { DeckSearchResult } from '@studiq/server/models/search.model';
import { CommandGroup, CommandItem } from '@studiq/ui';
import { Layers } from 'lucide-react';
import { useTranslations } from 'next-intl';

export function DeckSearchResults({
  decks,
  onSelect,
}: {
  decks: DeckSearchResult[];
  onSelect: (href: string) => void;
}) {
  const t = useTranslations('Search');
  if (decks.length === 0) return null;
  return (
    <CommandGroup heading={t('decks')}>
      {decks.map((deck) => (
        <CommandItem key={deck.id} value={`deck:${deck.id}`} onSelect={() => onSelect(deck.href)}>
          <Layers className="h-4 w-4" />
          <span className="truncate">{deck.title}</span>
          <span className="ml-auto text-xs text-muted-foreground">
            {t('cards', { count: deck.cardCount })} · {t(deck.shared ? 'shared' : 'personal')}
          </span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}
