import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { useQueryClient } from '@tanstack/react-query';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgs } from '@/hooks/use-orgs';
import { flashcardKeys } from '@/lib/query-keys';

type DeckOptions = { items: Deck[]; nextCursor: string | null; hasMore: boolean };

/** The decks a picker offers, under the active org. The API caps one page at 100. */
export function useDeckOptions() {
  const { activeOrg, isPending: orgsPending } = useOrgs();
  return useApiQuery<DeckOptions>({
    queryKey: flashcardKeys.decks.options(activeOrg?.id),
    url: '/api/v1/flashcards/decks?limit=200',
    enabled: !orgsPending,
  });
}

/** The list with the new deck in it. A list that was never read starts with that deck. */
export function withDeckOption(list: DeckOptions | undefined, deck: Deck): DeckOptions {
  const known = list ?? { items: [], nextCursor: null, hasMore: false };
  if (known.items.some((item) => item.id === deck.id)) return known;
  // The create response carries no card count.
  return { ...known, items: [...known.items, { ...deck, flashcard_count: 0 }] };
}

/**
 * Put a new deck into the picker list from the create response, so it shows even when the
 * refetch fails. The list alone decides afterwards: a deck deleted later leaves with it.
 */
export function useAddDeckOption() {
  const { activeOrg } = useOrgs();
  const queryClient = useQueryClient();
  return (deck: Deck) => {
    queryClient.setQueryData<DeckOptions>(flashcardKeys.decks.options(activeOrg?.id), (list) =>
      withDeckOption(list, deck),
    );
  };
}
