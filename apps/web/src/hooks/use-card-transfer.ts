import type { Deck } from '@studiq/server/models/flashcard-deck.model';
import { useTranslations } from 'next-intl';
import { useRef } from 'react';
import { toast } from 'sonner';
import { ApiError, apiGet } from '@/lib/api';
import { failureWithReason } from '@/lib/error-messages';
import { copyOnce, type UnconfirmedCopies } from '@/lib/unconfirmed-write';

async function countCards(deckId: string): Promise<number> {
  return (await apiGet<Deck>(`/api/v1/flashcards/decks/${deckId}`)).flashcard_count;
}

/** The move and copy actions of the deck screen (#1991). */
export function useCardTransfer(
  refetchDecks: () => Promise<{ data?: { items: Deck[] }; isSuccess: boolean }>,
  targetGoneMessage: string,
) {
  const tErr = useTranslations('Errors');
  // A second press while a move or copy runs would write it twice.
  const running = useRef(false);
  const unconfirmed = useRef<UnconfirmedCopies>(new Map());

  /** A 404 or 403 may name the target: read the decks again and look for it. */
  async function targetIsGone(error: unknown, targetDeckId: string) {
    if (!(error instanceof ApiError) || (error.status !== 404 && error.status !== 403))
      return false;
    const { data, isSuccess } = await refetchDecks();
    return isSuccess && !data?.items.some((deck) => deck.id === targetDeckId);
  }

  async function run(
    target: { id: string; failed: string; onGone: () => void },
    action: () => Promise<void>,
  ) {
    if (running.current) return;
    running.current = true;
    try {
      await action();
    } catch (error) {
      if (await targetIsGone(error, target.id)) {
        target.onGone();
        toast.error(targetGoneMessage);
      } else {
        toast.error(failureWithReason(error, target.failed, tErr));
      }
    } finally {
      running.current = false;
    }
  }

  function copy<T>(targetDeckId: string, ids: string[], request: () => Promise<T>) {
    return copyOnce(unconfirmed.current, { targetDeckId, ids }, countCards, request);
  }

  return { run, copy };
}
