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

/** A count that has arrived and is above zero; `undefined` is the stats before they load. */
const counted = (n: number | undefined): boolean => n !== undefined && n > 0;

export function checklistSteps(
  stats: ChecklistStats | undefined,
  classContext: ClassContext | null,
): ChecklistStep[] {
  const reviewed = counted(stats?.flashcardsPracticed);
  const createDeck: ChecklistStep = {
    key: 'create_deck',
    href: '/app/flashcards',
    done: counted(stats?.totalDecks),
  };

  if (!classContext) {
    return [
      createDeck,
      { key: 'add_flashcards', href: '/app/flashcards', done: counted(stats?.totalFlashcards) },
      { key: 'take_quiz', href: '/app/study', done: counted(stats?.totalQuizzes) },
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
