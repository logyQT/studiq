import type { Flashcard } from '@studiq/server/models/flashcard.model';

/** The dialog's result line: the card was added, or the last attempt failed. */
export type CardSaveResult = 'added' | 'failed';

/**
 * The draft in the add-flashcard dialog, plus what the dialog remembers across saves.
 *
 * `addedCount` is the confirmation count. `lastResult` is what the footer line shows and survives
 * the field reset: a write announcement would be missed after the fields clear, so the footer is
 * the only proof that the card saved. `savedCount` survives the field reset too so a close can
 * refresh the deck view once, instead of once per card: thirty saves behind the dialog would
 * otherwise refetch the card list thirty times.
 */
export interface CardDialogState {
  front: string;
  back: string;
  topicIds: string[];
  addedCount: number;
  lastResult: CardSaveResult | null;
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
    lastResult: null,
    savedCount: 0,
  };
}

/**
 * The state after one successful save.
 *
 * `stay` clears both fields for the next card and keeps the selected topics, because a run of
 * cards usually shares them; the confirmation and the save count advance and the dialog stays
 * open. `close` only records the save, because the close resets the rest.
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
        lastResult: 'added',
        savedCount: state.savedCount + 1,
      },
      close: false,
    };
  }
  return { state: { ...state, savedCount: state.savedCount + 1 }, close: true };
}

/**
 * The state after a failed save-and-stay. The failure takes the confirmation's slot and stands
 * until the next result or the close, because a toast disappears while the writer types on.
 */
export function cardDialogAfterFailedSave(state: CardDialogState): CardDialogState {
  return { ...state, lastResult: 'failed' };
}

/**
 * The state a new attempt starts from.
 *
 * An attempt start changes nothing in the footer: the last real result stands until the next real
 * result lands. Clearing it would announce the previous result while the request is still open,
 * which is one false announcement per retry.
 */
export function cardDialogBeforeSave(state: CardDialogState): CardDialogState {
  return state;
}

/** What the footer line shows, if anything: the failure outranks an earlier confirmation. */
export type CardDialogNotice = { kind: 'added'; count: number } | { kind: 'failed' } | null;

export function cardDialogNotice(
  state: Pick<CardDialogState, 'addedCount' | 'lastResult'>,
): CardDialogNotice {
  if (state.lastResult === 'failed') return { kind: 'failed' };
  if (state.addedCount > 0) return { kind: 'added', count: state.addedCount };
  return null;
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

/** The values a close can lose: both sides and the selected topics. */
export type CardDialogValues = Pick<CardDialogState, 'front' | 'back' | 'topicIds'>;

/**
 * The values a close request compares against.
 *
 * A new card starts blank; an edit starts at the loaded card, so opening a card and closing it
 * untouched is not a close with unsaved work.
 */
export function cardDialogBaseline(
  flashcard: Pick<Flashcard, 'front' | 'back' | 'flashcard_topic_assignments'> | null | undefined,
): CardDialogValues {
  const { front, back, topicIds } = cardDialogStateForOpen(flashcard);
  return { front, back, topicIds };
}

/** Whether a close request would lose work: either side or the topic selection differs. */
export function cardDialogIsDirty(initial: CardDialogValues, draft: CardDialogValues): boolean {
  return (
    initial.front !== draft.front ||
    initial.back !== draft.back ||
    !sameTopicIds(initial.topicIds, draft.topicIds)
  );
}

/** The same topics in another order are the same selection, not new work. */
function sameTopicIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const selected = new Set(a);
  return b.every((id) => selected.has(id));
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
