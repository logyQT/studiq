import { describe, expect, it } from 'vitest';
import { withDeckOption } from '@/hooks/use-deck-options';
import { deckFixture } from '#test/helpers/deck';

describe('withDeckOption', () => {
  it('starts a list that was never read with the new deck', () => {
    const list = withDeckOption(undefined, deckFixture({ id: 'new' }));

    expect(list.items.map((deck) => deck.id)).toEqual(['new']);
  });

  it('appends the deck once, with no cards', () => {
    const start = withDeckOption(undefined, deckFixture({ id: 'old' }));
    const added = withDeckOption(start, deckFixture({ id: 'new', flashcard_count: 7 }));

    expect(added.items.map((deck) => deck.flashcard_count)).toEqual([0, 0]);
    expect(withDeckOption(added, deckFixture({ id: 'new' }))).toBe(added);
  });
});
