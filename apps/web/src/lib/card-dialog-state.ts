import type { Flashcard } from '@studiq/server/models/flashcard.model';

/**
 * The draft in the add-flashcard dialog, plus what the dialog remembers across saves.
 *
 * `addedCount` is the "N cards added" counter. `savedCount` survives the field reset so a close
 * can refresh the deck view once, instead of once per card: thirty saves behind the dialog would
 * otherwise refetch the card list thirty times.
 */
export interface CardDialogState {
  front: string;
  back: string;
  topicIds: string[];
  addedCount: number;
  savedCount: number;
}

/** `close` is the regular Save; `stay` is Save and add another. */
export type CardSaveMode = 'close' | 'stay';

/** The state each open starts from: a new card is blank, an edit is filled, neither counts. */
export function cardDialogStateForOpen(
  flashcard: Pick<Flashcard, 'front' | 'back' | 'flashcard_topic_assignments'> | null | undefined,
): CardDialogState {
  return {
    front: flashcard?.front ?? '',
    back: flashcard?.back ?? '',
    topicIds: flashcard?.flashcard_topic_assignments?.map((a) => a.topic_id) ?? [],
    addedCount: 0,
    savedCount: 0,
  };
}

/**
 * The state after one successful save.
 *
 * `stay` clears both fields for the next card and keeps the selected topics, because a run of
 * cards usually shares them; the counter and the save count advance and the dialog stays open.
 * `close` only records the save, because the close resets the rest.
 */
export function cardDialogAfterSave(
  state: CardDialogState,
  mode: CardSaveMode,
): { state: CardDialogState; close: boolean } {
  if (mode === 'stay') {
    return {
      state: {
        ...state,
        front: '',
        back: '',
        addedCount: state.addedCount + 1,
        savedCount: state.savedCount + 1,
      },
      close: false,
    };
  }
  return { state: { ...state, savedCount: state.savedCount + 1 }, close: true };
}

/**
 * The state a close leaves behind, and whether the deck view must refresh.
 *
 * Cancel, Escape and Save all take this path: a card saved and then cancelled still has to appear,
 * and a dialog closed without a save must not refetch anything.
 */
export function cardDialogAfterClose(state: CardDialogState): {
  state: CardDialogState;
  refreshDeck: boolean;
} {
  return { state: cardDialogStateForOpen(null), refreshDeck: state.savedCount > 0 };
}

/**
 * Ctrl/Cmd+Enter saves and stays. Plain `Enter` must remain a newline: both fields hold multi-line
 * Markdown, and a back field that saved on `Enter` could not hold a list.
 */
export function isSaveAndAddAnotherShortcut(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isComposing?: boolean;
}): boolean {
  return (
    event.key === 'Enter' &&
    !event.isComposing &&
    (event.ctrlKey === true || event.metaKey === true)
  );
}
