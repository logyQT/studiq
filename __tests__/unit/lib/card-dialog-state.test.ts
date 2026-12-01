import {
  cardDialogAfterClose,
  cardDialogAfterSave,
  cardDialogStateForOpen,
  isSaveAndAddAnotherShortcut,
} from '@/lib/card-dialog-state';
import { describe, expect, it } from 'vitest';

// #1359 — adding cards by hand was one card per dialog: saving closed it and cleared the topics.
// Save and add another keeps the dialog open, clears the two fields, keeps the topics and counts
// the cards added, and the deck view refreshes once when the dialog closes, not once per card.

const EXISTING_CARD = {
  front: 'Existing front',
  back: 'Existing back',
  flashcard_topic_assignments: [{ topic_id: 'topic-a' }, { topic_id: 'topic-b' }],
};

describe('cardDialogStateForOpen', () => {
  it('starts a new card blank, with no topics and no count', () => {
    expect(cardDialogStateForOpen(null)).toStrictEqual({
      front: '',
      back: '',
      topicIds: [],
      addedCount: 0,
      savedCount: 0,
    });
  });

  it('pre-fills an existing card and shows no count', () => {
    expect(cardDialogStateForOpen(EXISTING_CARD)).toStrictEqual({
      front: 'Existing front',
      back: 'Existing back',
      topicIds: ['topic-a', 'topic-b'],
      addedCount: 0,
      savedCount: 0,
    });
  });
});

describe('cardDialogAfterSave', () => {
  const draft = {
    front: 'Front',
    back: 'Back',
    topicIds: ['topic-a', 'topic-b'],
    addedCount: 0,
    savedCount: 0,
  };

  it('save and add another clears the fields, keeps the topics and leaves the dialog open', () => {
    const after = cardDialogAfterSave(draft, 'stay');

    expect(after.close).toBe(false);
    expect(after.state.front).toBe('');
    expect(after.state.back).toBe('');
    expect(after.state.topicIds).toStrictEqual(['topic-a', 'topic-b']);
  });

  it('save and add another counts the card added', () => {
    const first = cardDialogAfterSave(draft, 'stay');
    const second = cardDialogAfterSave(first.state, 'stay');

    expect(first.state.addedCount).toBe(1);
    expect(second.state.addedCount).toBe(2);
    expect(second.state.topicIds).toStrictEqual(['topic-a', 'topic-b']);
  });

  it('the regular save asks for the dialog to close and records the save', () => {
    const after = cardDialogAfterSave(draft, 'close');

    expect(after.close).toBe(true);
    expect(after.state.savedCount).toBe(1);
    expect(after.state.addedCount).toBe(0);
  });
});

describe('cardDialogAfterClose', () => {
  it('refreshes nothing when no card was saved', () => {
    const after = cardDialogAfterClose(cardDialogStateForOpen(null));

    expect(after.refreshDeck).toBe(false);
    expect(after.state).toStrictEqual(cardDialogStateForOpen(null));
  });

  it('refreshes the deck once after a run of saved cards and resets the count', () => {
    let state = cardDialogStateForOpen(null);
    for (let i = 0; i < 3; i++) {
      ({ state } = cardDialogAfterSave(state, 'stay'));
    }

    const after = cardDialogAfterClose(state);

    expect(after.refreshDeck).toBe(true);
    expect(after.state.addedCount).toBe(0);
    expect(after.state.topicIds).toStrictEqual([]);
  });

  it('refreshes when a card was saved and then the dialog was cancelled', () => {
    const saved = cardDialogAfterSave(cardDialogStateForOpen(null), 'stay').state;

    expect(cardDialogAfterClose(saved).refreshDeck).toBe(true);
  });
});

describe('isSaveAndAddAnotherShortcut', () => {
  it('accepts Ctrl+Enter and Cmd+Enter', () => {
    expect(isSaveAndAddAnotherShortcut({ key: 'Enter', ctrlKey: true, metaKey: false })).toBe(true);
    expect(isSaveAndAddAnotherShortcut({ key: 'Enter', ctrlKey: false, metaKey: true })).toBe(true);
  });

  it('rejects plain Enter so the fields keep their newlines', () => {
    expect(isSaveAndAddAnotherShortcut({ key: 'Enter', ctrlKey: false, metaKey: false })).toBe(
      false,
    );
  });

  it('rejects another key with the same modifiers', () => {
    expect(isSaveAndAddAnotherShortcut({ key: 'k', ctrlKey: true, metaKey: false })).toBe(false);
  });

  it('rejects a chord typed during input-method composition', () => {
    expect(
      isSaveAndAddAnotherShortcut({
        key: 'Enter',
        ctrlKey: true,
        metaKey: false,
        isComposing: true,
      }),
    ).toBe(false);
  });
});
