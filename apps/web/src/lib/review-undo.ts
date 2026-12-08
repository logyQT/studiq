/**
 * Undo of the last rating (#1319). The session keeps the newest rating back from the server, so an
 * undo has nothing to take back there. Every rating has a growing `seq`.
 */
export interface PendingRating {
  seq: number;
  flashcardId: string;
  wasCorrect: boolean;
  confidenceLevel: number;
}

/** What a flush sends now and what it keeps: the newest `keep` ratings stay. */
export function splitPending(pending: PendingRating[], keep: number) {
  const cut = Math.max(0, pending.length - keep);
  return { send: pending.slice(0, cut), held: pending.slice(cut) };
}

/**
 * A rating that was ever sent cannot be undone, also when the send failed and it is back in the
 * buffer: the server may have written it before the answer was lost.
 */
export function canUndoRating(pending: PendingRating[], seq: number, highestSent: number): boolean {
  return seq > highestSent && pending.at(-1)?.seq === seq;
}

/** A held rating is not on the server yet, so its card still looks due or new there. */
export function withoutRated<T extends { id: string }>(cards: T[], pending: PendingRating[]): T[] {
  const rated = new Set(pending.map((rating) => rating.flashcardId));
  return cards.filter((card) => !rated.has(card.id));
}
