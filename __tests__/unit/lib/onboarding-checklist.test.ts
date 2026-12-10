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

const doneKeys = (...args: Parameters<typeof checklistSteps>) =>
  checklistSteps(...args)
    .filter((step) => step.done)
    .map((step) => step.key);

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

  it('ticks nothing before the stats arrive or while every count is zero', () => {
    expect(doneKeys(undefined, null)).toEqual([]);
    expect(doneKeys(NOTHING, null)).toEqual([]);
    expect(doneKeys(undefined, CLASS)).toEqual([]);
  });

  it.each([
    ['totalDecks', 'create_deck'],
    ['totalFlashcards', 'add_flashcards'],
    ['totalQuizzes', 'take_quiz'],
    ['flashcardsPracticed', 'review_cards'],
  ] as const)('ticks only its own step for one %s', (field, key) => {
    expect(doneKeys({ ...NOTHING, [field]: 1 }, null)).toEqual([key]);
  });

  it("ticks a class student's steps from what they opened", () => {
    expect(doneKeys(NOTHING, { ...CLASS, openedSharedDeck: true })).toEqual(['open_class_deck']);
    expect(doneKeys(NOTHING, { ...CLASS, openedAssignments: true })).toEqual(['check_assignments']);
    // A first review also counts as having opened the shared deck.
    expect(doneKeys({ ...NOTHING, flashcardsPracticed: 1 }, CLASS)).toEqual([
      'open_class_deck',
      'first_review',
    ]);
    expect(doneKeys({ ...NOTHING, totalDecks: 1 }, CLASS)).toEqual(['create_deck']);
  });
});
