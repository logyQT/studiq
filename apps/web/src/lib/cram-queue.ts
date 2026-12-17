/**
 * Cram queue semantics (#617, #1966).
 *
 * Cram consumes its queue from the front and is side-effect-free: nothing here
 * talks to the API, it only decides which card the session shows next.
 *
 * The four-button mapping is the operator-approved one (`#606`):
 *   1 „Nie pamiętam (reset)" → re-queue the card after 4 other cards
 *   2 „Trudne (zostań)"      → re-queue the card after 2 other cards
 *   3 „Dobrze (dalej)"       → the card is done for this session
 *   4 „Łatwe (zakończ)"      → the card is done for this session
 *
 * `next` and `remove` share their queue effect, which is inherent in the
 * approved mapping („dalej" / „zakończ"); the labels still communicate intent.
 * Re-inserting at the literal front would make `reset` and `stay`
 * indistinguishable from repeating the same card forever (#1966), so both
 * re-queue at a bounded position measured in other cards. When the remaining
 * queue is shorter than that position, the card goes to the end; a single-card
 * queue therefore keeps its only card.
 */
export type CramAction = 'reset' | 'stay' | 'next' | 'remove';

const REQUEUE_DELAY: Record<'reset' | 'stay', number> = {
  reset: 4,
  stay: 2,
};

export function applyCramAction<T>(queue: T[], action: CramAction): T[] {
  if (queue.length === 0) return queue;

  switch (action) {
    case 'stay':
    case 'reset': {
      const rest = queue.slice(1);
      const index = Math.min(REQUEUE_DELAY[action], rest.length);
      return [...rest.slice(0, index), ...queue.slice(0, 1), ...rest.slice(index)];
    }
    case 'next':
      return queue.slice(1);
    case 'remove':
      return queue.slice(1);
    default:
      // Unreachable for the `CramAction` union; keeps every path returning a queue.
      return queue;
  }
}

/** Maps the 1–4 rating buttons to their cram queue action. */
export function cramActionForRating(confidenceLevel: number): CramAction {
  switch (confidenceLevel) {
    case 1:
      return 'reset';
    case 2:
      return 'stay';
    case 3:
      return 'next';
    default:
      return 'remove';
  }
}
