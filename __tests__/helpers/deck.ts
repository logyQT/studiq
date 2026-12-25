import type { Deck } from '@studiq/server/models/flashcard-deck.model';

/** A personal, empty deck of `me`, for client tests that read a deck list. */
export function deckFixture(over: Partial<Deck> = {}): Deck {
  return {
    id: 'deck',
    name: 'Verbs',
    description: null,
    created_by: 'me',
    organization_id: 'org',
    created_at: '2026-01-01T12:00:00Z',
    updated_at: '2026-01-01T12:00:00Z',
    flashcard_count: 0,
    ...over,
  };
}
