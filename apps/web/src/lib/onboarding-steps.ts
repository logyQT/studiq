import { AccountType } from '@studiq/authz';

/** The descriptors of the one "Next steps" list (ADR-0016 §4.10). */

export type OnboardingPersona = AccountType;

export interface StudentChecklistStats {
  totalDecks: number;
  totalFlashcards: number;
  totalQuestionsCreated: number;
  totalQuizzes: number;
  flashcardsPracticed: number;
}

/** What a class student has in front of them; `null` for a self-study student. */
export interface ClassMembership {
  hasSharedDeck: boolean;
  openedSharedDeck: boolean;
  hasAssignments: boolean;
  openedAssignments: boolean;
}

export interface EducatorChecklistData {
  /** Questions and flashcards of the teacher's space. */
  contentTotal: number;
  groupCount: number;
  hasStudent: boolean;
}

export interface ManagerChecklistData {
  hasTeacher: boolean;
  groupCount: number;
  /** The plan includes `branding`: without it the step is hidden, not undone. */
  canBrand: boolean;
  branded: boolean;
}

export type OnboardingStepsInput =
  | {
      persona: AccountType.STUDENT;
      membership: ClassMembership | null;
      stats: StudentChecklistStats | undefined;
    }
  | { persona: AccountType.EDUCATOR; membership?: null; educator: EducatorChecklistData }
  | { persona: AccountType.MANAGER; membership?: null; manager: ManagerChecklistData };

export type OnboardingStepKey =
  | 'invite_teachers'
  | 'create_group'
  | 'brand'
  | 'create_class'
  | 'bring_material'
  | 'invite_students'
  | 'create_deck'
  | 'take_quiz'
  | 'join_class'
  | 'open_class_deck'
  | 'first_review'
  | 'check_assignments';

export type OnboardingLabelKey = `steps.${OnboardingStepKey}`;

export interface OnboardingStep {
  key: OnboardingStepKey;
  labelKey: OnboardingLabelKey;
  href: string;
  done: boolean;
  /** Not required for "all done": joining a class or a personal deck beside a class. */
  optional?: boolean;
}

const MAKE_MATERIAL_HREF = '/app/ai';
const TEACH_MATERIAL_HREF = '/edu/ai';

function step(
  key: OnboardingStepKey,
  href: string,
  done: boolean,
  optional = false,
): OnboardingStep {
  return {
    key,
    labelKey: `steps.${key}`,
    href,
    done,
    ...(optional ? { optional: true } : {}),
  };
}

/** A count that has arrived and is above zero; `undefined` is the stats before they load. */
const counted = (n: number | undefined): boolean => n !== undefined && n > 0;

export function getOnboardingSteps(input: OnboardingStepsInput): OnboardingStep[] {
  if (input.persona === AccountType.MANAGER) {
    const steps = [
      step('invite_teachers', '/manage/invites', input.manager.hasTeacher),
      step('create_group', '/manage/groups', input.manager.groupCount > 0),
    ];
    if (input.manager.canBrand) {
      steps.push(step('brand', '/manage/settings', input.manager.branded));
    }
    return steps;
  }
  if (input.persona === AccountType.EDUCATOR) {
    return [
      step('create_class', '/edu/groups', input.educator.groupCount > 0),
      step('bring_material', TEACH_MATERIAL_HREF, input.educator.contentTotal > 0),
      step('invite_students', '/edu/groups', input.educator.hasStudent),
    ];
  }

  const { stats, membership } = input;
  const reviewed = counted(stats?.flashcardsPracticed);
  const hasMaterial = counted(stats?.totalFlashcards) || counted(stats?.totalQuestionsCreated);
  const createDeck = step('create_deck', '/app/flashcards', counted(stats?.totalDecks));

  if (!membership) {
    return [
      createDeck,
      step('bring_material', MAKE_MATERIAL_HREF, hasMaterial),
      step('take_quiz', '/app/study/quiz', counted(stats?.totalQuizzes)),
      step('join_class', '/setup?intent=join', false, true),
    ];
  }

  const steps: OnboardingStep[] = [];
  if (membership.hasSharedDeck) {
    steps.push(step('open_class_deck', '/app/flashcards', membership.openedSharedDeck || reviewed));
  }
  steps.push(step('first_review', '/app/study', reviewed));
  if (membership.hasAssignments) {
    steps.push(step('check_assignments', '/app/assignments', membership.openedAssignments));
  }
  steps.push(step('bring_material', MAKE_MATERIAL_HREF, hasMaterial));
  steps.push({ ...createDeck, optional: true });
  return steps;
}

export function allStepsDone(steps: OnboardingStep[]): boolean {
  return steps.every((entry) => entry.done || entry.optional);
}

export interface ChecklistRead {
  /** React Query `isPending` — no data has resolved for this read. */
  isPending: boolean;
  /** React Query `isError` — the read failed. */
  isError: boolean;
  /** React Query `isFetching` — a request is in flight, possibly over a cached copy. */
  isFetching: boolean;
}

export interface ChecklistGateInput {
  /** The persona of the page matches the caller and the scope exists. */
  enabled: boolean;
  dismissed: boolean;
  /** Another read feeds the list (the class membership) and has not settled. */
  pending?: boolean;
  /** The entitlement set that decides whether the branding step exists is still loading. */
  entitlementsPending?: boolean;
  /** `/me/orgs` failed with no cached answer: the scope the list resolves under is unknown. */
  orgsError?: boolean;
  /** `/me/entitlements` failed with no cached answer: whether the branding step exists is unknown. */
  entitlementsError?: boolean;
  /** Only the reads this persona, scope and plan need: a read that is off is not a wait. */
  reads: ChecklistRead[];
}

export type ChecklistGateState = 'hidden' | 'loading' | 'ready';

/**
 * The card renders only when every read that feeds it has settled with an answer.
 *
 * `!isPending` alone is not enough (#347, #305): on a client-side return React Query
 * paints the cached copy and replaces it when the background refetch lands, so a step
 * would flip after the first paint. A failed read is not knowledge of "nothing there"
 * either — `data ?? []` would paint a false zero — so the card stays out until a later
 * read succeeds.
 */
export function resolveChecklistGate({
  enabled,
  dismissed,
  pending = false,
  entitlementsPending = false,
  orgsError = false,
  entitlementsError = false,
  reads,
}: ChecklistGateInput): ChecklistGateState {
  if (!enabled || dismissed) return 'hidden';
  if (orgsError || entitlementsError) return 'hidden';
  if (reads.some((read) => read.isError)) return 'hidden';
  if (pending || entitlementsPending || reads.some((read) => read.isPending || read.isFetching)) {
    return 'loading';
  }
  return 'ready';
}

export interface ChecklistScope {
  persona: OnboardingPersona;
  orgId?: string | null;
  inClass?: boolean;
}

export interface ChecklistStorageKeys {
  dismiss: string;
  completed: string;
}

/**
 * Storage keys of one browser scope. Staff dashboards are org-scoped, so a dismissal
 * for org A survives a reload and does not hide org B; a class student is org-scoped
 * too (a second class shows its steps again); the self-study student keeps one key.
 */
export function onboardingStorageKeys({
  persona,
  orgId,
  inClass = false,
}: ChecklistScope): ChecklistStorageKeys | null {
  if (persona === AccountType.STUDENT) {
    if (!inClass) {
      return { dismiss: 'app_onboarding_dismissed', completed: 'app_onboarding_completed' };
    }
    if (!orgId) return null;
    return {
      dismiss: `app_onboarding_dismissed:${orgId}`,
      completed: `app_onboarding_completed:${orgId}`,
    };
  }
  if (!orgId) return null;
  const area = persona === AccountType.EDUCATOR ? 'edu' : 'manage';
  return {
    dismiss: `onboarding_dismissed:${area}:${orgId}`,
    completed: `onboarding_completed:${area}:${orgId}`,
  };
}

export interface FlagStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Reads a browser flag; blocked storage reads as absent. */
export function readStoredFlag(storage: FlagStorage, key: string): boolean {
  try {
    return storage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

/** Writes a browser flag; blocked storage is ignored. */
export function writeStoredFlag(storage: FlagStorage, key: string): void {
  try {
    storage.setItem(key, 'true');
  } catch {
    /* ignore */
  }
}

/**
 * Claims a one-shot browser event. Returns `true` only for the first caller of that
 * key, so a refetch or a second mount posts no second event; a reload reads the flag.
 */
export function claimChecklistEvent(storage: FlagStorage, key: string): boolean {
  try {
    if (storage.getItem(key) === 'true') return false;
    storage.setItem(key, 'true');
    return true;
  } catch {
    return true;
  }
}
