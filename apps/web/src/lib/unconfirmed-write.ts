import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { ApiError, isNetworkError } from '@/lib/api';

/**
 * A write whose result is unknown: the connection dropped, the server failed, or the answer
 * could not be read. A refusal (4xx) is a result: nothing was written (#1991).
 */
export function isUnconfirmedWrite(error: unknown): boolean {
  return !(error instanceof ApiError) || isNetworkError(error) || error.status >= 500;
}

/** What a deck create with an unknown result would have left behind. */
export interface UnconfirmedDeck {
  name: string;
  /** The decks that were already there, so none of them counts as the new one. */
  knownIds: ReadonlySet<string>;
}

/**
 * The deck that the unconfirmed create wrote, or undefined. It is new and empty, which keeps
 * the source deck of a move out even when it has the same name.
 */
export function findCreatedDeck<
  T extends Pick<Deck, 'id' | 'name' | 'created_by' | 'flashcard_count'>,
>(decks: T[], { name, knownIds }: UnconfirmedDeck, userId: string): T | undefined {
  return decks.find(
    (deck) =>
      !knownIds.has(deck.id) &&
      deck.created_by === userId &&
      deck.flashcard_count === 0 &&
      deck.name.trim() === name.trim(),
  );
}

/** The card count of the target deck before each copy whose result is unknown. */
export type UnconfirmedCopies = Map<string, number>;

/**
 * Copy cards without writing them twice. After an unknown result, the next try reads the
 * target deck first: when it already grew by the number of cards, nothing is sent.
 */
export async function copyOnce<T>(
  unconfirmed: UnconfirmedCopies,
  { targetDeckId, ids }: { targetDeckId: string; ids: string[] },
  countCards: (deckId: string) => Promise<number>,
  copy: () => Promise<T>,
): Promise<{ alreadyCopied: true } | { alreadyCopied: false; result: T }> {
  const key = `${targetDeckId}:${ids.toSorted().join()}`;
  const count = await countCards(targetDeckId);
  const before = unconfirmed.get(key);
  if (before !== undefined && count >= before + ids.length) {
    unconfirmed.delete(key);
    return { alreadyCopied: true };
  }
  try {
    const result = await copy();
    unconfirmed.delete(key);
    return { alreadyCopied: false, result };
  } catch (error) {
    if (isUnconfirmedWrite(error)) unconfirmed.set(key, before ?? count);
    throw error;
  }
}
