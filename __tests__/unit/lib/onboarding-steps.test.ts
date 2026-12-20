import { AccountType } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import {
  allStepsDone,
  type ChecklistRead,
  claimChecklistEvent,
  type FlagStorage,
  getOnboardingSteps,
  onboardingStorageKeys,
  readStoredFlag,
  resolveChecklistGate,
  type StudentChecklistStats,
  writeStoredFlag,
} from '@/lib/onboarding-steps';

const NOTHING: StudentChecklistStats = {
  totalDecks: 0,
  totalFlashcards: 0,
  totalQuestionsCreated: 0,
  totalQuizzes: 0,
  flashcardsPracticed: 0,
};

const CLASS = {
  hasSharedDeck: true,
  openedSharedDeck: false,
  hasAssignments: true,
  openedAssignments: false,
};

const keys = (steps: ReturnType<typeof getOnboardingSteps>) => steps.map((step) => step.key);
const doneKeys = (steps: ReturnType<typeof getOnboardingSteps>) =>
  steps.filter((step) => step.done).map((step) => step.key);

function studentSteps(stats: StudentChecklistStats | undefined, membership: typeof CLASS | null) {
  return getOnboardingSteps({ persona: AccountType.STUDENT, stats, membership });
}

function educatorSteps(
  input: Partial<{ contentTotal: number; groupCount: number; hasStudent: boolean }>,
) {
  return getOnboardingSteps({
    persona: AccountType.EDUCATOR,
    educator: { contentTotal: 0, groupCount: 0, hasStudent: false, ...input },
  });
}

function managerSteps(
  input: Partial<{ hasTeacher: boolean; groupCount: number; canBrand: boolean; branded: boolean }>,
) {
  return getOnboardingSteps({
    persona: AccountType.MANAGER,
    manager: { hasTeacher: false, groupCount: 0, canBrand: false, branded: false, ...input },
  });
}

describe('the merged Next steps resolver (ADR-0016 §4.10)', () => {
  it('gives a manager the teacher and group steps, and no seat or student step', () => {
    const steps = managerSteps({});
    expect(keys(steps)).toEqual(['invite_teachers', 'create_group']);
    expect(steps.map((step) => step.href)).toEqual(['/manage/invites', '/manage/groups']);
    expect(steps.every((step) => !step.done)).toBe(true);
  });

  it('ticks the manager teacher step for the teacher role only', () => {
    expect(doneKeys(managerSteps({ hasTeacher: true }))).toEqual(['invite_teachers']);
  });

  it('ticks the manager group step from one group', () => {
    expect(doneKeys(managerSteps({ groupCount: 1 }))).toEqual(['create_group']);
  });

  it('hides the branding step without the branding entitlement, not undone', () => {
    expect(keys(managerSteps({ branded: true }))).not.toContain('brand');
    expect(keys(managerSteps({ canBrand: true }))).toContain('brand');
    expect(doneKeys(managerSteps({ canBrand: true }))).toEqual([]);
    expect(doneKeys(managerSteps({ canBrand: true, branded: true }))).toEqual(['brand']);
  });

  it('gives an educator the class, material and student steps', () => {
    const steps = educatorSteps({});
    expect(keys(steps)).toEqual(['create_class', 'bring_material', 'invite_students']);
    expect(steps.map((step) => step.href)).toEqual(['/edu/groups', '/edu/ai', '/edu/groups']);
  });

  it.each([
    ['contentTotal', 2, 'bring_material'],
    ['groupCount', 1, 'create_class'],
    ['hasStudent', true, 'invite_students'],
  ] as const)('ticks the educator step for one %s', (field, value, key) => {
    expect(doneKeys(educatorSteps({ [field]: value }))).toEqual([key]);
  });

  it('gives a self-study student the deck, material, quiz and join steps', () => {
    const steps = studentSteps(NOTHING, null);
    expect(keys(steps)).toEqual(['create_deck', 'bring_material', 'take_quiz', 'join_class']);
    expect(steps.map((step) => step.href)).toEqual([
      '/app/flashcards',
      '/app/ai',
      '/app/study/quiz',
      '/setup?intent=join',
    ]);
    expect(steps.some((step) => step.href === '/app/join')).toBe(false);
  });

  it('keeps the join step optional so a self-study student can finish the list', () => {
    const steps = studentSteps(NOTHING, null);
    expect(steps.at(-1)).toMatchObject({ key: 'join_class', done: false, optional: true });
    expect(
      allStepsDone(
        studentSteps({ ...NOTHING, totalDecks: 1, totalFlashcards: 1, totalQuizzes: 1 }, null),
      ),
    ).toBe(true);
    expect(allStepsDone(steps)).toBe(false);
  });

  it('ticks self-study steps only from their own counter', () => {
    expect(doneKeys(studentSteps(undefined, null))).toEqual([]);
    expect(doneKeys(studentSteps(NOTHING, null))).toEqual([]);
    expect(doneKeys(studentSteps({ ...NOTHING, totalDecks: 1 }, null))).toEqual(['create_deck']);
    expect(doneKeys(studentSteps({ ...NOTHING, totalFlashcards: 1 }, null))).toEqual([
      'bring_material',
    ]);
    expect(doneKeys(studentSteps({ ...NOTHING, totalQuestionsCreated: 1 }, null))).toEqual([
      'bring_material',
    ]);
    expect(doneKeys(studentSteps({ ...NOTHING, totalQuizzes: 1 }, null))).toEqual(['take_quiz']);
    expect(doneKeys(studentSteps({ ...NOTHING, flashcardsPracticed: 1 }, null))).toEqual([]);
  });

  it("ticks a class student's steps from the class reads and browser flags", () => {
    const steps = studentSteps(NOTHING, CLASS);
    expect(keys(steps)).toEqual([
      'open_class_deck',
      'first_review',
      'check_assignments',
      'bring_material',
      'create_deck',
    ]);
    expect(keys(steps)).not.toContain('take_quiz');
    expect(keys(steps)).not.toContain('join_class');
    expect(doneKeys(studentSteps(NOTHING, { ...CLASS, openedSharedDeck: true }))).toEqual([
      'open_class_deck',
    ]);
    expect(doneKeys(studentSteps(NOTHING, { ...CLASS, openedAssignments: true }))).toEqual([
      'check_assignments',
    ]);
    // A first review also counts as having opened the shared deck.
    expect(doneKeys(studentSteps({ ...NOTHING, flashcardsPracticed: 1 }, CLASS))).toEqual([
      'open_class_deck',
      'first_review',
    ]);
    expect(doneKeys(studentSteps({ ...NOTHING, totalDecks: 1 }, CLASS))).toEqual(['create_deck']);
  });

  it('hides the class steps that have nothing to open', () => {
    expect(
      keys(studentSteps(NOTHING, { ...CLASS, hasSharedDeck: false, hasAssignments: false })),
    ).toEqual(['first_review', 'bring_material', 'create_deck']);
  });

  it('does not count the optional class deck towards "all done"', () => {
    const steps = studentSteps(
      { ...NOTHING, flashcardsPracticed: 1, totalFlashcards: 1 },
      { ...CLASS, openedAssignments: true },
    );
    expect(steps.at(-1)).toMatchObject({ key: 'create_deck', done: false, optional: true });
    expect(allStepsDone(steps)).toBe(true);
  });

  it('does not tick a class step before the class reads arrive', () => {
    expect(doneKeys(studentSteps(undefined, CLASS))).toEqual([]);
    expect(doneKeys(studentSteps(undefined, CLASS))).not.toContain('first_review');
  });

  it('derives the label key of every step from the one namespace', () => {
    const steps = [
      ...managerSteps({ canBrand: true }),
      ...educatorSteps({}),
      ...studentSteps(NOTHING, CLASS),
    ];
    for (const step of steps) {
      expect(step.labelKey).toBe(`steps.${step.key}`);
    }
  });
});

const settled: ChecklistRead = { isPending: false, isError: false, isFetching: false };

const stateOf = (
  reads: ChecklistRead[],
  overrides: Partial<Parameters<typeof resolveChecklistGate>[0]> = {},
) =>
  resolveChecklistGate({
    enabled: true,
    dismissed: false,
    reads,
    ...overrides,
  });

describe('when the Next steps card may paint', () => {
  it('hides the card outside its persona scope', () => {
    expect(stateOf([settled], { enabled: false })).toBe('hidden');
  });

  it('hides the card for a dismissed scope', () => {
    expect(stateOf([settled], { dismissed: true })).toBe('hidden');
  });

  it('waits while a read has no answer yet', () => {
    expect(stateOf([settled, { ...settled, isPending: true }])).toBe('loading');
  });

  it('waits for another pending read, such as the class membership', () => {
    expect(stateOf([settled], { pending: true })).toBe('loading');
  });

  it('waits for the entitlement set that decides whether the branding step exists', () => {
    expect(stateOf([settled], { entitlementsPending: true })).toBe('loading');
  });

  it('waits for a refetch over a cached copy, so no step flips after the first paint', () => {
    expect(stateOf([settled, { ...settled, isFetching: true }])).toBe('loading');
  });

  it('reads a failed step as unknown, never as an empty list', () => {
    expect(stateOf([settled, { ...settled, isError: true }])).toBe('hidden');
  });

  it('hides the card when the org read failed with no cached answer', () => {
    expect(stateOf([settled], { orgsError: true })).toBe('hidden');
  });

  it('hides the card when the entitlement read failed with no cached answer', () => {
    expect(stateOf([settled], { entitlementsError: true })).toBe('hidden');
  });

  it('paints once every read that feeds a step has settled', () => {
    expect(stateOf([settled, settled])).toBe('ready');
  });
});

describe('the dismissal and completion keys per browser scope', () => {
  it('keys a manager per organization, so org A never hides org B', () => {
    const a = onboardingStorageKeys({ persona: AccountType.MANAGER, orgId: 'org-a' });
    const b = onboardingStorageKeys({ persona: AccountType.MANAGER, orgId: 'org-b' });
    expect(a).toEqual({
      dismiss: 'onboarding_dismissed:manage:org-a',
      completed: 'onboarding_completed:manage:org-a',
    });
    expect(a?.dismiss).not.toBe(b?.dismiss);
    expect(onboardingStorageKeys({ persona: AccountType.MANAGER, orgId: 'org-a' })).toEqual(a);
  });

  it('keys an educator per organization too', () => {
    expect(onboardingStorageKeys({ persona: AccountType.EDUCATOR, orgId: 'org-a' })?.dismiss).toBe(
      'onboarding_dismissed:edu:org-a',
    );
  });

  it('keeps one key on the student personal dashboard', () => {
    expect(
      onboardingStorageKeys({ persona: AccountType.STUDENT, orgId: 'org-a', inClass: false }),
    ).toEqual({
      dismiss: 'app_onboarding_dismissed',
      completed: 'app_onboarding_completed',
    });
  });

  it('treats a student with no inClass flag as the personal dashboard', () => {
    expect(onboardingStorageKeys({ persona: AccountType.STUDENT, orgId: 'org-a' })).toEqual({
      dismiss: 'app_onboarding_dismissed',
      completed: 'app_onboarding_completed',
    });
  });

  it('keys a class student per organization, so a second class shows its steps', () => {
    expect(
      onboardingStorageKeys({ persona: AccountType.STUDENT, orgId: 'org-a', inClass: true })
        ?.dismiss,
    ).toBe('app_onboarding_dismissed:org-a');
    expect(
      onboardingStorageKeys({ persona: AccountType.STUDENT, orgId: 'org-b', inClass: true })
        ?.dismiss,
    ).toBe('app_onboarding_dismissed:org-b');
  });

  it('has no key for staff outside an organization', () => {
    expect(onboardingStorageKeys({ persona: AccountType.MANAGER, orgId: null })).toBeNull();
    expect(onboardingStorageKeys({ persona: AccountType.EDUCATOR, orgId: undefined })).toBeNull();
    expect(
      onboardingStorageKeys({ persona: AccountType.STUDENT, orgId: null, inClass: true }),
    ).toBeNull();
  });
});

function memoryStorage(initial: Record<string, string> = {}): FlagStorage & {
  values: Map<string, string>;
} {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

const blockedStorage: FlagStorage = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
};

describe('browser flags', () => {
  it('reads and writes a stored dismissal', () => {
    const storage = memoryStorage();
    expect(readStoredFlag(storage, 'dismiss')).toBe(false);
    writeStoredFlag(storage, 'dismiss');
    expect(storage.values.get('dismiss')).toBe('true');
    expect(readStoredFlag(storage, 'dismiss')).toBe(true);
  });

  it('treats blocked storage as no flag on read and ignores a write', () => {
    expect(readStoredFlag(blockedStorage, 'dismiss')).toBe(false);
    expect(() => writeStoredFlag(blockedStorage, 'dismiss')).not.toThrow();
  });

  it('claims a completion event only once across mounts', () => {
    const storage = memoryStorage();
    expect(claimChecklistEvent(storage, 'completed')).toBe(true);
    expect(storage.values.get('completed')).toBe('true');
    expect(claimChecklistEvent(storage, 'completed')).toBe(false);
    // A second scope key is its own one-shot event.
    expect(claimChecklistEvent(storage, 'completed:org-b')).toBe(true);
  });

  it('returns true for the first claim when storage is blocked', () => {
    expect(claimChecklistEvent(blockedStorage, 'completed')).toBe(true);
  });
});
