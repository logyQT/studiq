import { registry, z } from '@studiq/server/lib/zod';

const SEARCH_TYPES = ['deck', 'topic', 'flashcard'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export const SearchQuerySchema = registry.register(
  'SearchQuery',
  z.object({
    q: z.string().min(1),
    /** Per type, so a large card set cannot crowd out the decks and topics. */
    limit: z.number().int().min(1).max(50).default(10),
    types: z
      .array(z.enum(SEARCH_TYPES))
      .min(1)
      .default([...SEARCH_TYPES]),
  }),
);

export type FlashcardSearchResult = {
  type: 'flashcard';
  id: string;
  title: string;
  subtitle: string;
  decks: { id: string; name: string; href: string }[];
  rank: number;
};

export type DeckSearchResult = {
  type: 'deck';
  id: string;
  title: string;
  cardCount: number;
  shared: boolean;
  href: string;
  rank: number;
};

export type TopicSearchResult = {
  type: 'topic';
  id: string;
  title: string;
  cardCount: number;
  href: string;
  rank: number;
};

export type SearchResult = DeckSearchResult | TopicSearchResult | FlashcardSearchResult;
