'use client';

import { guardedLeave } from '@/lib/leave-guard';
import type { SearchResult } from '@studiq/server/models/search.model';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@studiq/ui';
import { BookOpen } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { ContainerSearchResults } from '@/components/search/container-search-results';
import { useApiQuery } from '@/hooks/use-api';
import { useDebounce } from '@/hooks/use-debounce';

export function AppSearch() {
  const t = useTranslations('DashboardLayout');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const debouncedQuery = useDebounce(query, 300);

  const {
    data: results,
    isLoading,
    isError,
  } = useApiQuery<SearchResult[]>({
    queryKey: ['search', debouncedQuery],
    url: `/api/v1/search?q=${encodeURIComponent(debouncedQuery)}&limit=10`,
    enabled: debouncedQuery.length >= 2,
  });

  /** A result with no deck has no page to open: `/app/flashcards/[deckId]` needs a deck. */
  const rows = (results ?? []).flatMap((result) =>
    result.type === 'flashcard' && result.decks.length > 0 ? [result] : [],
  );
  const decks = (results ?? []).flatMap((result) => (result.type === 'deck' ? [result] : []));
  const topics = (results ?? []).flatMap((result) => (result.type === 'topic' ? [result] : []));

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setOpen(true);
      }
      if (e.key === '/' && !open) {
        const tag = document.activeElement?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          setOpen(true);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  /**
   * A closed palette must not keep its query: cmdk's selection dies with the
   * unmounted list, and a kept query reopens the old rows and makes the next
   * keystroke append to it (#1828).
   */
  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) setQuery('');
  }

  function handleSelect(href: string) {
    handleOpenChange(false);
    guardedLeave(() => router.push(href));
  }

  return (
    <CommandDialog open={open} onOpenChange={handleOpenChange} shouldFilter={false}>
      <CommandInput placeholder={t('search_placeholder')} value={query} onValueChange={setQuery} />
      <CommandList>
        {isLoading && <CommandEmpty>{t('search_loading')}</CommandEmpty>}
        {!isLoading && isError && <CommandEmpty>{t('search_error')}</CommandEmpty>}
        {!isLoading &&
          !isError &&
          debouncedQuery.length >= 2 &&
          rows.length + decks.length + topics.length === 0 && (
            <CommandEmpty>{t('search_no_results')}</CommandEmpty>
          )}
        <ContainerSearchResults decks={decks} topics={topics} onSelect={handleSelect} />
        {rows.map((result) => (
          <CommandGroup key={result.id} heading={result.title}>
            {result.decks.map((deck) => (
              <CommandItem
                key={deck.id}
                value={`${result.id}:${deck.id}`}
                onSelect={() => handleSelect(deck.href)}
              >
                <BookOpen className="h-4 w-4" />
                <span>{deck.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  );
}
