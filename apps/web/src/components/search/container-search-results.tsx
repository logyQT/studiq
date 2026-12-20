'use client';

import type { DeckSearchResult, TopicSearchResult } from '@studiq/server/models/search.model';
import { CommandGroup, CommandItem } from '@studiq/ui';
import { Layers, type LucideIcon, Tags } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

type Container = DeckSearchResult | TopicSearchResult;

function ResultGroup<T extends Container>({
  heading,
  Icon,
  results,
  detail,
  onSelect,
}: {
  heading: string;
  Icon: LucideIcon;
  results: T[];
  detail: (result: T) => ReactNode;
  onSelect: (href: string) => void;
}) {
  if (results.length === 0) return null;
  return (
    <CommandGroup heading={heading}>
      {results.map((result) => (
        <CommandItem
          key={result.id}
          value={`${result.type}:${result.id}`}
          onSelect={() => onSelect(result.href)}
        >
          <Icon className="h-4 w-4" />
          <span className="truncate">{result.title}</span>
          <span className="ml-auto text-xs text-muted-foreground">{detail(result)}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

/** The decks and then the topics of a search answer: the places that hold cards. */
export function ContainerSearchResults({
  decks,
  topics,
  onSelect,
}: {
  decks: DeckSearchResult[];
  topics: TopicSearchResult[];
  onSelect: (href: string) => void;
}) {
  const t = useTranslations('Search');
  return (
    <>
      <ResultGroup
        heading={t('decks')}
        Icon={Layers}
        results={decks}
        detail={(deck) =>
          `${t('cards', { count: deck.cardCount })} · ${t(deck.shared ? 'shared' : 'personal')}`
        }
        onSelect={onSelect}
      />
      <ResultGroup
        heading={t('topics')}
        Icon={Tags}
        results={topics}
        detail={(topic) => t('cards', { count: topic.cardCount })}
        onSelect={onSelect}
      />
    </>
  );
}
