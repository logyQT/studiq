import { describe, expect, it } from 'vitest';
import { allStepsDone, checklistSteps } from '@/lib/onboarding-checklist';

const NOTHING = { totalDecks: 0, totalFlashcards: 0, totalQuizzes: 0, flashcardsPracticed: 0 };
const CLASS = {
  hasSharedDeck: true,
  openedSharedDeck: false,
  hasAssignments: true,
  openedAssignments: false,
};
const keys = (...args: Parameters<typeof checklistSteps>) =>
  checklistSteps(...args).map((step) => step.key);

describe('checklistSteps (#1332)', () => {
  it('picks the steps from the situation', () => {
    expect(keys(NOTHING, null)).toEqual([
      'create_deck',
      'add_flashcards',
      'take_quiz',
      'review_cards',
    ]);
    expect(keys(NOTHING, CLASS)).toEqual([
      'open_class_deck',
      'first_review',
      'check_assignments',
      'create_deck',
    ]);
  });

  it('hides the steps that have nothing to open', () => {
    expect(keys(NOTHING, { ...CLASS, hasSharedDeck: false, hasAssignments: false })).toEqual([
      'first_review',
      'create_deck',
    ]);
  });

  it('ticks the review only after a review, never because cards are due', () => {
    const due = { ...NOTHING, dueToday: 5 };
    expect(checklistSteps(due, null).at(-1)?.done).toBe(false);
    expect(checklistSteps({ ...NOTHING, flashcardsPracticed: 1 }, null).at(-1)?.done).toBe(true);
  });

  it('does not count the optional deck towards "all done"', () => {
    const steps = checklistSteps(
      { ...NOTHING, flashcardsPracticed: 1 },
      { ...CLASS, openedAssignments: true },
    );
    expect(steps.at(-1)).toMatchObject({ key: 'create_deck', done: false, optional: true });
    expect(allStepsDone(steps)).toBe(true);
  });
});
