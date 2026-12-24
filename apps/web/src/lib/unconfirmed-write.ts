import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { ApiError, isNetworkError } from '@/lib/api';
import type { ContentFormValues } from '@/lib/share-fields';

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
  description: string;
  visibility: 'personal' | 'group';
  /** The decks that were already there, so none of them counts as the new one. */
  knownIds: ReadonlySet<string>;
  /** When the create was sent. */
  startedAt: number;
}

/**
 * Whether the next try of a deck create reads the list first: after an unknown result, and
 * after an ended session, when the user signs in and tries again (#2080).
 */
export function checksDeckBeforeRetry(error: unknown): boolean {
  return isUnconfirmedWrite(error) || (error instanceof ApiError && error.status === 401);
}

/** What makes two creates the same deck: the organization and everything that was sent. */
export function deckAttemptKey(orgId: string | undefined, data: ContentFormValues): string {
  return JSON.stringify([
    orgId,
    data.name.trim(),
    (data.description || '').trim(),
    data.visibility,
    data.groupIds?.toSorted(),
  ]);
}

/** How far the server clock may run behind the browser's. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * The deck that the unconfirmed create wrote, or undefined. It is new and empty, which keeps
 * the source deck of a move out even when it has the same name.
 */
export function findCreatedDeck<
  T extends Pick<
    Deck,
    'id' | 'name' | 'description' | 'visibility' | 'created_by' | 'created_at' | 'flashcard_count'
  >,
>(decks: T[], attempt: UnconfirmedDeck, userId: string): T | undefined {
  return decks.find(
    (deck) =>
      !attempt.knownIds.has(deck.id) &&
      deck.created_by === userId &&
      deck.flashcard_count === 0 &&
      deck.name.trim() === attempt.name.trim() &&
      (deck.description ?? '').trim() === attempt.description.trim() &&
      (deck.visibility ?? attempt.visibility) === attempt.visibility &&
      // `created_at` is optional on the model. Without it the other fields decide.
      (deck.created_at === undefined ||
        Date.parse(deck.created_at) >= attempt.startedAt - CLOCK_SKEW_MS),
  );
}

const unconfirmedDecks = new WeakMap<object, Map<string, UnconfirmedDeck>>();

/**
 * The creates with an unknown result, by what was sent. They belong to the query cache of the
 * app and not to the picker, so closing the picker does not forget them. A create that sends
 * something else does not match, and is sent.
 */
export function unconfirmedDecksOf(owner: object): Map<string, UnconfirmedDeck> {
  let known = unconfirmedDecks.get(owner);
  if (!known) {
    known = new Map();
    unconfirmedDecks.set(owner, known);
  }
  return known;
}

/** The card count of the target deck before each copy whose result is unknown. */
export type UnconfirmedCopies = Map<string, number>;

/**
 * Copy cards without writing them twice. After an unknown result, the next try reads the
 * target deck first: when it already grew by the number of cards, nothing is sent
 * and the answer is `null`.
 */
export async function copyOnce<T>(
  unconfirmed: UnconfirmedCopies,
  { targetDeckId, ids }: { targetDeckId: string; ids: string[] },
  countCards: (deckId: string) => Promise<number>,
  copy: () => Promise<T>,
): Promise<{ result: T } | null> {
  const key = `${targetDeckId}:${ids.toSorted().join()}`;
  const count = await countCards(targetDeckId);
  const before = unconfirmed.get(key);
  if (before !== undefined && count >= before + ids.length) {
    unconfirmed.delete(key);
    return null;
  }
  try {
    const result = await copy();
    unconfirmed.delete(key);
    return { result };
  } catch (error) {
    if (isUnconfirmedWrite(error)) unconfirmed.set(key, before ?? count);
    throw error;
  }
}
