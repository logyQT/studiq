import type { WeakDeckItem, WeakTopicItem } from '@studiq/server/models/stats.model';

/**
 * A weak-points row is a deck or a topic, and the two carry the id in their own
 * field (`deckId` / `topicId`), so the row id is read off the item — never a
 * slug and never an encoded name (#1341).
 */
export type WeakPointScope = 'deck' | 'topic';

/** Due cards per deck or per topic, keyed by id: `byDeck` / `byTopic` of the breakdown read. */
export type DueByScope = Record<string, number>;

/**
 * The reply of `GET /api/v1/flashcards/practice/due/breakdown`, reduced to the
 * counts the weak-points rows read.
 */
export interface DueBreakdown {
  byDeck: DueByScope;
  byTopic: DueByScope;
}

export function weakPointId(item: WeakDeckItem | WeakTopicItem): string {
  return 'deckId' in item ? item.deckId : item.topicId;
}

/** The scheduled review, filtered to the row's deck or topic. */
export function reviewHref(scope: WeakPointScope, id: string): string {
  return scope === 'deck'
    ? `/app/study/session/review?decks=${id}`
    : `/app/study/session/review?topics=${id}`;
}

/**
 * Cram is side-effect-free practice. The session reads one deck as `deckId`
 * (the picker's scope) and a topic scope as `topics` (the weak-topic row).
 */
export function cramHref(scope: WeakPointScope, id: string): string {
  return scope === 'deck'
    ? `/app/study/session/cram?deckId=${id}`
    : `/app/study/session/cram?topics=${id}`;
}

/**
 * A row with nothing due has no scheduled session to open. Review stays on
 * screen and says why, instead of hiding: it becomes possible again once a card
 * in that deck or topic is due.
 *
 * An unknown count is not a zero count: while the breakdown read is pending or
 * has failed, the count is `undefined` and Review stays available, because a
 * session opened then shows its own empty state and claiming "Nothing due" for a
 * read that never answered is a false reason.
 */
export function isNothingDue(dueCount: number | undefined): boolean {
  return dueCount !== undefined && dueCount <= 0;
}
