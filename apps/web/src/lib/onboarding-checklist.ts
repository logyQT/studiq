/** The steps of the student checklist on `/app`, picked from the student's situation (#1332). */

export interface ChecklistStats {
  totalDecks: number;
  totalFlashcards: number;
  totalQuizzes: number;
  flashcardsPracticed: number;
}

/** What a class student has in front of them; `null` for a self-study student. */
export interface ClassContext {
  hasSharedDeck: boolean;
  openedSharedDeck: boolean;
  hasAssignments: boolean;
  openedAssignments: boolean;
}

export interface ChecklistStep {
  key:
    | 'open_class_deck'
    | 'first_review'
    | 'check_assignments'
    | 'create_deck'
    | 'add_flashcards'
    | 'take_quiz'
    | 'review_cards';
  href: string;
  done: boolean;
  /** Not counted towards "all done". */
  optional?: boolean;
}

export function checklistSteps(
  stats: ChecklistStats | undefined,
  classContext: ClassContext | null,
): ChecklistStep[] {
  const reviewed = (stats?.flashcardsPracticed ?? 0) > 0;
  const createDeck: ChecklistStep = {
    key: 'create_deck',
    href: '/app/flashcards',
    done: (stats?.totalDecks ?? 0) > 0,
  };

  if (!classContext) {
    return [
      createDeck,
      { key: 'add_flashcards', href: '/app/flashcards', done: (stats?.totalFlashcards ?? 0) > 0 },
      { key: 'take_quiz', href: '/app/study', done: (stats?.totalQuizzes ?? 0) > 0 },
      { key: 'review_cards', href: '/app/study', done: reviewed },
    ];
  }

  const steps: ChecklistStep[] = [];
  if (classContext.hasSharedDeck) {
    steps.push({
      key: 'open_class_deck',
      href: '/app/flashcards',
      done: classContext.openedSharedDeck || reviewed,
    });
  }
  steps.push({ key: 'first_review', href: '/app/study', done: reviewed });
  if (classContext.hasAssignments) {
    steps.push({
      key: 'check_assignments',
      href: '/app/assignments',
      done: classContext.openedAssignments,
    });
  }
  steps.push({ ...createDeck, optional: true });
  return steps;
}

export function allStepsDone(steps: ChecklistStep[]): boolean {
  return steps.every((step) => step.done || step.optional);
}
