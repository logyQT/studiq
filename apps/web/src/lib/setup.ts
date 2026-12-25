import { AccountType } from '@studiq/authz';
import { isPurchaseIntent, type SignupIntent } from '@studiq/server/lib/signup-intent';

/**
 * Why the caller reached `/setup`. Only a gated first run shows the progress
 * bar; a returning, invited or opt-in visit never does (ADR-0016 §4.6).
 */
export type SetupOrigin = 'first-run' | 'returning' | 'invite' | 'intent';

/** The action step offers only what the persona may do (ADR-0016 §4.6). */
export type SetupAction = 'join' | 'create' | 'skip';

/** The persona's home once setup is done (ADR-0015 §7.1). */
export type SetupDestination = '/app' | '/edu' | '/manage';

/** A Done target: the persona home, the quiz for `start-quiz`, or its upgrade page. */
export type SetupDoneDestination =
  SetupDestination | '/app/study/quiz' | '/app/upgrade' | '/edu/upgrade' | '/manage/upgrade';

/** An action a transition preselected, e.g. the institution link's create. */
export type SetupPendingAction = 'create' | 'join';

/**
 * What the invitation token in the URL can still do, asked of the public preview
 * (`GET /api/v1/organization/invites?token=…`).
 *
 * `spent` is the preview refusing the token: it was used or it expired, no row
 * carries it, or the read failed. All of them answer one question for a completed
 * account — there is no invitation left to accept — and `null` is the one answer
 * that is not an answer yet (#1877, R3-B1).
 */
export type InviteTokenState = 'usable' | 'spent' | null;

export interface SetupStateInput {
  /**
   * The persona the flow acts as: the verified token claim, the packet this tab
   * just sent, or the card picked on the type step. `null` means untyped. The
   * row is never this value (ADR-0016 §4.3).
   */
  accountType: AccountType | null | undefined;
  /** `useAuth().isLoading` — `/auth/me` has no answer yet, so the claim is unknown. */
  isAuthPending?: boolean;
  /** `profiles.account_type` — the row `/setup/state` reports; `null` is untyped. */
  rowAccountType: AccountType | null;
  /** `/setup/state` has no answer yet, so the row/claim comparison cannot run. */
  isRowPending?: boolean;
  /** Memberships `/me/orgs` reported. Read only after the list settles. */
  orgsCount: number;
  /** React Query `isPending` — the `['orgs']` query has no answer yet. */
  isPending: boolean;
  /** React Query `isFetching` — a request is in flight, a refetch included. */
  isFetching: boolean;
  /** `/me/orgs` failed. A failed read is not an empty list (#305). */
  isError: boolean;
  /** `?intent=join`: the caller asked to join another space. */
  intent?: 'join' | null;
  /** The invitation token carried by `?intent=join&token=…`. */
  token?: string | null;
  /** What that token can still do; `null` while the preview has no answer. */
  inviteTokenState?: InviteTokenState;
  /** The action a transition preselected, e.g. the institution link's create. */
  pendingAction?: SetupPendingAction | null;
  /** `profiles.setup_completed_at`: the first run is complete. */
  setupCompletedAt: string | null;
  /** Why the caller reached `/setup`. */
  origin: SetupOrigin;
  /** `/setup/state`'s first-run hint from the CTA that started registration. */
  signupIntent?: SignupIntent | null;
}

interface SetupStateMeta {
  origin: SetupOrigin;
  setupCompletedAt: string | null;
}

/**
 * The setup screen's whole answer. The two metadata fields live on every
 * variant so `resolveSetupProgress` derives the count from the state alone and
 * cannot become a second state machine (ADR-0016 §4.1, §4.6).
 */
export type SetupState =
  | (SetupStateMeta & { step: 'loading' })
  | (SetupStateMeta & { step: 'error'; reason: 'orgs' })
  | (SetupStateMeta & { step: 'refresh' })
  | (SetupStateMeta & { step: 'type'; preselect?: 'institution' })
  | (SetupStateMeta & {
      step: 'action';
      persona: AccountType | null;
      actions: SetupAction[];
      pendingAction?: SetupPendingAction;
    })
  | (SetupStateMeta & {
      step: 'done';
      destination: SetupDestination;
      doneDestination: SetupDoneDestination;
    });

export interface SetupProgress {
  completed: number;
  total: number;
}

/**
 * The fixed three-step model: account created (done on arrival), persona, space
 * (ADR-0016 §4.6). The denominator never changes, so the bar cannot jump.
 */
export const SETUP_PROGRESS_TOTAL = 3;

const DESTINATION_BY_PERSONA: Record<AccountType, SetupDestination> = {
  [AccountType.STUDENT]: '/app',
  [AccountType.EDUCATOR]: '/edu',
  [AccountType.MANAGER]: '/manage',
};

const PERSONA_BY_DESTINATION: Record<SetupDestination, AccountType> = {
  '/app': AccountType.STUDENT,
  '/edu': AccountType.EDUCATOR,
  '/manage': AccountType.MANAGER,
};

const UPGRADE_BY_PERSONA: Record<AccountType, SetupDoneDestination> = {
  [AccountType.STUDENT]: '/app/upgrade',
  [AccountType.EDUCATOR]: '/edu/upgrade',
  [AccountType.MANAGER]: '/manage/upgrade',
};

/**
 * The intent is a first-run hint and a token or join intent suppresses it
 * (ADR-0016 §4.1, #1192). A completed run never reads it.
 */
function hintActive(
  input: Pick<SetupStateInput, 'setupCompletedAt' | 'token' | 'intent'>,
): boolean {
  return input.setupCompletedAt === null && !hasToken(input.token) && input.intent !== 'join';
}

/** The Done target a first-run hint selects for a persona, or its home. */
function hintedDoneDestination(
  persona: AccountType,
  signupIntent: SignupIntent | null | undefined,
  active: boolean,
): SetupDoneDestination {
  if (!active) return DESTINATION_BY_PERSONA[persona];
  if (signupIntent === 'start-quiz' && persona === AccountType.STUDENT) return '/app/study/quiz';
  if (isPurchaseIntent(signupIntent)) return UPGRADE_BY_PERSONA[persona];
  return DESTINATION_BY_PERSONA[persona];
}

/**
 * The persona the finalize response wrote. The destination is derived from the
 * persona server-side (`DESTINATION_BY_PERSONA`), so it is the same answer even
 * when the follow-up `/setup/state` read has not landed — or failed. Without it
 * an untyped accept has no persona source at all, and the shell would fall back
 * to the type step for a run the profile already finished (ADR-0016 §4.1).
 */
export function resolvePersonaFromDestination(
  destination: SetupDestination | null,
): AccountType | null {
  return destination ? PERSONA_BY_DESTINATION[destination] : null;
}

/** An invitation is usable only with a non-empty token; `?intent=join` alone is not. */
function hasToken(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.length > 0;
}

/** Staff must hold a space before their area dashboards can show data (§4.13). */
function isStaff(persona: AccountType): boolean {
  return persona === AccountType.EDUCATOR || persona === AccountType.MANAGER;
}

/** A student may join or skip; staff must join or create a space (§4.6). */
function actionsFor(persona: AccountType): SetupAction[] {
  return persona === AccountType.STUDENT ? ['join', 'skip'] : ['create', 'join'];
}

/**
 * The one place that decides a first-run destination (ADR-0016 §4.1).
 *
 * An untyped caller is answered before any org-list status: its `/me/orgs`
 * answers `401`, so waiting on that read would trap it on `loading` or show an
 * `orgs` error instead of the type step. The untyped join branch comes first
 * because the accept endpoint types the account from the invitation.
 *
 * A typed caller waits on the settled list (`!isPending && !isFetching`, the
 * rule from #305), then treats a failed read as `error` — never as an empty
 * list, which is the historical defect. `?intent=join` outranks `done` because
 * a member who asked to join another space must see the join action. That intent
 * is the live handoff only: the shell drops it the moment its packet commits, so
 * a finished join renders Done and never re-paints the step it already left. A
 * set `setupCompletedAt` answers `done` even with no membership for a student:
 * completion is a first-run fact, not a count of organizations. A staff account
 * with no organization is the exception: its area dashboard redirects back to
 * `/setup` because every staff query is organization-scoped (§4.13), so it gets
 * the action step until an organization exists.
 *
 * A completed account carrying a token is decided by the token, not by the
 * marker alone (#1877, R3-B1): a **spent** token means there is nothing to
 * accept, so a reload inside the accept window lands on Done rather than
 * reopening a step that can never finish (D-R2-1); a **usable** token is a fresh
 * invitation to a second space, so it takes the join action; an unknown state
 * waits, because both of those answers are still possible.
 *
 * A deliberate student skip counts as completion: slice 4 writes
 * `setup_completed_at` in the same finalize packet, so a repeat visit answers
 * `done` and the bar does not reappear (ADR-0016 §4.6).
 *
 * The row and the claim are compared before anything else once both answer. A
 * typed row with a different claim — including no claim at all — is a session
 * older than the account, so the resolver answers `refresh` and paints neither
 * the type step nor an action (ADR-0016 §4.3). The row alone never decides a
 * step: an untyped row with a typed claim is the claim's answer.
 */
export function resolveSetupState(input: SetupStateInput): SetupState {
  const meta: SetupStateMeta = {
    origin: input.origin,
    setupCompletedAt: input.setupCompletedAt,
  };

  // The claim is unknown until `/auth/me` answers. Painting the type step in
  // that window shows a typed account the first-run cards and lets a click
  // outrank the real claim, so the shell waits instead.
  if (input.isAuthPending) return { ...meta, step: 'loading' };

  // The row is the other half of the comparison below. A step painted before it
  // answers would let a stale row decide, or flash the type cards at an account
  // a packet just typed.
  if (input.isRowPending) return { ...meta, step: 'loading' };

  // The claim and the row disagree, so the session is older than the account:
  // `/auth/me` reported the row fresh from the database while the token carries
  // no claim (or another one). The shell advances only on the claim, so it shows
  // the refresh state instead of a step the caller may not reach (ADR-0016 §4.3).
  if (input.rowAccountType != null && input.accountType !== input.rowAccountType) {
    return { ...meta, step: 'refresh' };
  }

  if (input.accountType == null) {
    if (input.intent === 'join' && hasToken(input.token)) {
      return {
        ...meta,
        step: 'action',
        persona: null,
        actions: ['join'],
        pendingAction: 'join',
      };
    }
    const markedInstitution = hintActive(input) && input.signupIntent === 'university-plan';
    return {
      ...meta,
      step: 'type',
      ...(markedInstitution ? { preselect: 'institution' as const } : {}),
    };
  }

  if (input.isPending || input.isFetching) return { ...meta, step: 'loading' };
  if (input.isError) return { ...meta, step: 'error', reason: 'orgs' };

  const staffNeedsSpace = isStaff(input.accountType) && input.orgsCount === 0;

  // A token in the URL is one of two states, and only the preview knows which:
  // spent means the accept that used it already wrote the marker, so a reload
  // inside the response window (or in an old tab) must land on Done, never on
  // the join step for a token nothing can accept (#1877, D-R2-1); usable means
  // the invitation is fresh, and a completed account accepts it like anyone
  // else. Unknown waits rather than guess between the two (R3-B1). A staff
  // account with no organisation keeps the action step even for a spent token,
  // because Done would send its area button back to `/setup` (§4.13).
  if (input.setupCompletedAt != null && hasToken(input.token)) {
    if (input.inviteTokenState === 'spent') {
      if (staffNeedsSpace) {
        return {
          ...meta,
          step: 'action',
          persona: input.accountType,
          actions: actionsFor(input.accountType),
        };
      }
      return {
        ...meta,
        step: 'done',
        destination: DESTINATION_BY_PERSONA[input.accountType],
        doneDestination: hintedDoneDestination(
          input.accountType,
          input.signupIntent,
          hintActive(input),
        ),
      };
    }
    if (input.inviteTokenState !== 'usable') return { ...meta, step: 'loading' };
  }

  // The bare intent keeps the opt-in "join another space" surface (ADR-0016
  // §4.1). A usable token reaches it too: every invitation link forwards here
  // with `intent=join`, and a fresh token is exactly what that intent acts on.
  if (input.intent === 'join') {
    return {
      ...meta,
      step: 'action',
      persona: input.accountType,
      actions: ['join'],
      pendingAction: 'join',
    };
  }

  if (input.setupCompletedAt != null && !staffNeedsSpace) {
    return {
      ...meta,
      step: 'done',
      destination: DESTINATION_BY_PERSONA[input.accountType],
      doneDestination: hintedDoneDestination(
        input.accountType,
        input.signupIntent,
        hintActive(input),
      ),
    };
  }

  if (input.orgsCount > 0) {
    return {
      ...meta,
      step: 'done',
      destination: DESTINATION_BY_PERSONA[input.accountType],
      doneDestination: hintedDoneDestination(
        input.accountType,
        input.signupIntent,
        hintActive(input),
      ),
    };
  }

  return {
    ...meta,
    step: 'action',
    persona: input.accountType,
    actions: actionsFor(input.accountType),
    ...(input.pendingAction ? { pendingAction: input.pendingAction } : {}),
  };
}

/**
 * The progress bar's count, derived from the state it is shown beside.
 *
 * A count exists only during a gated first run and only until
 * `setup_completed_at` is written. `loading` and `error` answer `null` so the
 * component keeps its last rendered count instead of resetting (ADR-0016 §4.6).
 * `done` counts the last step even before the marker lands, because the space
 * already exists.
 */
export function resolveSetupProgress(state: SetupState): SetupProgress | null {
  if (state.origin !== 'first-run') return null;
  if (state.setupCompletedAt != null) return null;
  if (state.step === 'loading' || state.step === 'error' || state.step === 'refresh') return null;

  const completed = state.step === 'type' ? 1 : state.step === 'action' ? 2 : SETUP_PROGRESS_TOTAL;
  return { completed, total: SETUP_PROGRESS_TOTAL };
}

/**
 * The destination the Done screen navigates to. The finalize response is
 * authoritative for a run that just finished; the captured response target
 * carries the first-run intent past the local completion marker, and the
 * resolver's hinted destination is the fallback for a returning visit.
 */
export function resolveDoneDestination(
  responseDestination: SetupDestination | null,
  state: SetupState,
  responseDoneDestination: SetupDoneDestination | null = null,
): SetupDoneDestination | null {
  if (state.step !== 'done') return null;
  if (responseDestination !== null) return responseDoneDestination ?? responseDestination;
  return state.doneDestination;
}

export interface FinalizeDoneTargetInput {
  /** The home the finalize response named. */
  destination: SetupDestination;
  /** The action the packet ran (skip, create or join). */
  action: SetupAction;
  /** The persona the packet wrote. */
  persona: AccountType | null;
  signupIntent: SignupIntent | null;
  /** The server marker before this packet (null on a first run). */
  setupCompletedAt: string | null;
  token: string | null;
  intent: 'join' | null;
}

/**
 * The Done target of the first Done after this finalize packet. The intent is
 * captured here because the refetched state reports null once the marker is
 * written. An invitation/join keeps the persona home; a create keeps a purchase
 * override (the university-plan buyer creates a space first), and a student
 * skip keeps the start-quiz target.
 */
export function resolveFinalizeDoneTarget(input: FinalizeDoneTargetInput): SetupDoneDestination {
  const { destination, action, persona, signupIntent } = input;

  if (action === 'join' || !hintActive(input) || !persona) return destination;

  if (signupIntent === 'start-quiz' && persona === AccountType.STUDENT && destination === '/app') {
    return '/app/study/quiz';
  }

  if (isPurchaseIntent(signupIntent)) return UPGRADE_BY_PERSONA[persona];

  return destination;
}

/**
 * `setup.started` belongs to the first `/setup` render of a gated first run
 * (ADR-0016 §4.11). The state read must have settled, otherwise a returning or
 * completed account fires it during the loading window.
 */
export function shouldEmitSetupStarted(input: {
  authResolved: boolean;
  stateResolved: boolean;
  origin: SetupOrigin;
  setupCompletedAt: string | null;
}): boolean {
  return (
    input.authResolved &&
    input.stateResolved &&
    input.origin === 'first-run' &&
    input.setupCompletedAt === null
  );
}
