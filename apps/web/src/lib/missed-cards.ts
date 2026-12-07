/** The missed cards of a session after one rating: a wrong card joins the list once (#1350). */
export function withMissedCard<Card extends { id: string }>(
  missed: Card[],
  card: Card,
  wasCorrect: boolean,
): Card[] {
  if (wasCorrect || missed.some((other) => other.id === card.id)) return missed;
  return [...missed, card];
}
