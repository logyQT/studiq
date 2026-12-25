'use client';

import { AccountType } from '@studiq/authz';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { useOrgs } from '@/hooks/use-orgs';
import { apiGet, apiPost } from '@/lib/api';
import { invalidateAuthority } from '@/lib/query-cache';
import {
  classifySetupError,
  clearsInviteHandoff,
  resolveCompletionFact,
  resolveInviteTokenState,
  setupFailureReason,
  type SetupSubmitError,
} from '@/lib/setup-flow';
import {
  resolveDoneDestination,
  resolveFinalizeDoneTarget,
  resolvePersonaFromDestination,
  resolveSetupProgress,
  resolveSetupState,
  shouldEmitSetupStarted,
  type SetupAction,
  type SetupDestination,
  type SetupDoneDestination,
  type SetupOrigin,
  type SetupPendingAction,
  type SetupProgress,
  type SetupState,
} from '@/lib/setup';
import type { SignupIntent } from '@studiq/server/lib/signup-intent';

interface SetupStateResponse {
  accountType: AccountType | null;
  setupCompletedAt: string | null;
  signupIntent: SignupIntent | null;
}

export interface SetupFinalizeResponse {
  destination: SetupDestination;
  organizationId: string | null;
}

/**
 * Drop the invite handoff from the address bar in this task, not in a scheduled
 * navigation.
 *
 * `router.replace` schedules its URL write, so a reload between the committed
 * packet and that write still captured `?intent=join&token=<spent>` and rebuilt
 * the join step from it (#1877, D-R2-1). This call is the whole URL write: the
 * step renders from state, and a soft navigation to the same route would fetch
 * an RSC payload the Done step does not need. A client navigation in this window
 * is not free — a reload that aborts that fetch makes the router fall back to a
 * document navigation, which cancels the reload the caller just asked for
 * (#1880, Firefox `NS_BINDING_ABORTED`).
 */
function dropHandoffFromUrl(): void {
  window.history.replaceState(window.history.state, '', '/setup');
}

/**
 * The shell's state and its one write.
 *
 * The step is never stored: `resolveSetupState` derives it from the claim (or
 * the persona picked on the type step), the settled org list and
 * `setup_completed_at`. The hook adds only what the resolver cannot know — the
 * local persona before the confirm, the chosen action and the form open under
 * it — and feeds it back as resolver input, so there is no second step machine.
 *
 * Nothing is written before the confirm: the persona, the join/create payload
 * and the idempotency key travel in one packet to `/api/v1/setup/finalize`.
 */
export function useSetupFlow() {
  const { user, refresh, isLoading: authLoading, claimedAccountType } = useAuth();
  const {
    orgs,
    isPending: orgsPending,
    isFetching: orgsFetching,
    isError: orgsError,
    refetch: refetchOrgs,
  } = useOrgs();
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();

  // The verified token claim is the only persona the shell may advance on; the
  // row below is its counterpart for the mismatch check, never a substitute.
  const claim = claimedAccountType;

  /**
   * The `/join?token=…` handoff, copied out of the URL once and held in state.
   *
   * A committed packet must stop describing a pending join before its first
   * `await`: reading `?intent=join` on every render kept the intent alive while
   * the two refetches below were in flight, so the action card (or the join form
   * again) painted between Confirm and Done (#1877). A failed packet keeps the
   * handoff, so the token and the reason stay on screen.
   */
  const [handoff, setHandoff] = useState<{ intent: 'join' | null; token: string | null }>(() => ({
    intent: searchParams.get('intent') === 'join' ? 'join' : null,
    token: searchParams.get('token'),
  }));
  const intent = handoff.intent;
  const token = handoff.token;

  const stateQuery = useQuery<SetupStateResponse>({
    queryKey: ['setup-state'],
    queryFn: () => apiGet<SetupStateResponse>('/api/v1/setup/state'),
    enabled: !!user,
  });

  /**
   * The handoff token's own state, from the public preview the join form reads.
   *
   * The completion marker alone cannot say whether the token in the URL is the
   * one an accept just spent or a fresh invitation: a completed account that
   * opens a second org's link must reach the join action, and only a spent token
   * lands on Done (#1877, R3-B1). `staleTime: 0` keeps the answer the token's
   * own: a cached `usable` must not survive the accept another tab just wrote.
   */
  const invitePreview = useQuery({
    queryKey: ['invite-token', token],
    queryFn: () =>
      apiGet<unknown>(`/api/v1/organization/invites?token=${encodeURIComponent(token ?? '')}`),
    enabled: Boolean(token),
    staleTime: 0,
  });
  const inviteTokenState = resolveInviteTokenState({
    isSuccess: invitePreview.isSuccess,
    error: invitePreview.error,
  });

  const [chosenPersona, setChosenPersona] = useState<AccountType | null>(null);
  const [pendingAction, setPendingAction] = useState<SetupPendingAction | null>(null);
  const [selectedAction, setSelectedAction] = useState<SetupAction | null>(
    intent === 'join' && token ? 'join' : null,
  );
  // `/join?token=…` forwards here with `intent=join&token=…`: the visitor asked to
  // join, so the join form is the step, with the token already in its field.
  const [formOpen, setFormOpen] = useState(intent === 'join' && Boolean(token));
  const [completedAt, setCompletedAt] = useState<string | null>(null);
  const [responseDestination, setResponseDestination] = useState<SetupDestination | null>(null);
  const [responseDoneDestination, setResponseDoneDestination] =
    useState<SetupDoneDestination | null>(null);
  const [submitError, setSubmitError] = useState<SetupSubmitError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const startedRef = useRef(false);
  const personaCompletedRef = useRef(false);
  const completedRef = useRef(false);
  const idempotencyRef = useRef<{ action: SetupAction; key: string } | null>(null);

  // The claim always wins: a locally chosen persona cannot outrank a typed
  // account. A locally chosen persona covers an untyped caller before its write.
  // The packet this tab just sent covers the window before the refreshed claim
  // lands; the profile row never stands in for the claim (ADR-0016 §4.3, §4.6).
  const serverCompletedAt = stateQuery.data?.setupCompletedAt ?? null;
  // The server's marker is the completion fact; the local value only covers the
  // window before `/setup/state` reports the row the finalize packet just wrote.
  const setupCompletedAt = resolveCompletionFact({
    serverCompletedAt,
    localCompletedAt: completedAt,
  });
  const rowAccountType = stateQuery.data?.accountType ?? null;
  // The response is the write itself: it outranks the local pick (an invitation
  // names the persona, not the card the caller tapped) and survives a
  // `/setup/state` read that has not landed or failed (ADR-0016 §4.1).
  const responsePersona = resolvePersonaFromDestination(responseDestination);
  const effectivePersona = claim ?? responsePersona ?? chosenPersona;
  const isLocalChoice = claim === null && chosenPersona !== null;
  // A completion fact outranks the org read for a student: a returning (or
  // just-finished) run is Done even when that read is still settling or failed
  // (ADR-0016 §4.1). A completed staff caller still needs the settled org read
  // because a staff account without an organisation gets the action step
  // (§4.13), so the read decides between action and Done.
  const completed = setupCompletedAt !== null;
  const staff =
    effectivePersona === AccountType.EDUCATOR || effectivePersona === AccountType.MANAGER;
  const skipOrgRead = !(completed && staff) && (isLocalChoice || completed);

  const origin: SetupOrigin = setupCompletedAt
    ? 'returning'
    : intent === 'join'
      ? 'intent'
      : 'first-run';

  const state: SetupState = useMemo(
    () =>
      resolveSetupState({
        accountType: effectivePersona,
        isAuthPending: authLoading,
        rowAccountType,
        // An untyped caller cannot read `/me/orgs`; once a local persona is
        // chosen, that 401 belongs to the untyped claim, not to this step. The
        // row read is session-only, so it answers for every caller.
        isRowPending: skipOrgRead ? false : stateQuery.isPending,
        orgsCount: orgs.length,
        isPending: skipOrgRead ? false : stateQuery.isPending || orgsPending,
        isFetching: skipOrgRead ? false : stateQuery.isFetching || orgsFetching,
        isError: skipOrgRead ? false : stateQuery.isError || orgsError,
        // The untyped join branch of the resolver is the invite handoff: the
        // accept writes the persona from the invitation row, so the token is
        // enough and no local persona is needed (ADR-0016 §4.1, §4.5).
        intent,
        token,
        inviteTokenState,
        pendingAction: pendingAction ?? (intent === 'join' ? 'join' : null),
        setupCompletedAt,
        origin,
        signupIntent: stateQuery.data?.signupIntent ?? null,
      }),
    [
      effectivePersona,
      authLoading,
      rowAccountType,
      skipOrgRead,
      orgs.length,
      stateQuery.isPending,
      stateQuery.isFetching,
      stateQuery.isError,
      stateQuery.data?.signupIntent,
      orgsPending,
      orgsFetching,
      orgsError,
      intent,
      token,
      inviteTokenState,
      pendingAction,
      setupCompletedAt,
      origin,
    ],
  );

  const progress: SetupProgress | null = resolveSetupProgress(state);

  // A spent token must not reopen the join form on the returning staff action step (§4.13).
  const staffActionAfterSpentToken =
    inviteTokenState === 'spent' &&
    token !== null &&
    state.step === 'action' &&
    state.actions.includes('create');
  const clearSpentHandoff =
    inviteTokenState === 'spent' &&
    token !== null &&
    (state.step === 'done' || staffActionAfterSpentToken);
  const effectiveSelectedAction = staffActionAfterSpentToken ? null : selectedAction;
  const effectiveFormOpen = staffActionAfterSpentToken ? false : formOpen;

  // A reload into a spent token from an old tab has no packet to clear the URL.
  // The clear is the completed answer's, and only a spent token produces it: an
  // incomplete account keeps the handoff (the join step is where its bounded
  // "already used" message belongs), and a usable token keeps the join step
  // (#1877, D-R2-1, R3-B1).
  useEffect(() => {
    if (!clearSpentHandoff) return;
    setHandoff({ intent: null, token: null });
    if (staffActionAfterSpentToken) {
      setSelectedAction(null);
      setFormOpen(false);
      setSubmitError(null);
    }
    dropHandoffFromUrl();
  }, [clearSpentHandoff, staffActionAfterSpentToken]);

  const emit = useCallback((event: string, extra?: Record<string, string>) => {
    void apiPost('/api/v1/setup/events', { event, ...extra }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (startedRef.current) return;
    if (!user) return;
    if (
      !shouldEmitSetupStarted({
        authResolved: !authLoading,
        stateResolved: stateQuery.isSuccess,
        origin,
        setupCompletedAt,
      })
    ) {
      return;
    }
    startedRef.current = true;
    emit('setup.started');
  }, [authLoading, emit, origin, setupCompletedAt, stateQuery.isSuccess, user]);

  const selectPersona = useCallback(
    (persona: AccountType) => {
      setChosenPersona(persona);
      setPendingAction(null);
      setSelectedAction(null);
      setFormOpen(false);
      setSubmitError(null);
      emit('setup.persona_selected', { persona });
    },
    [emit],
  );

  const selectInstitution = useCallback(() => {
    setChosenPersona(AccountType.MANAGER);
    setPendingAction('create');
    setSelectedAction('create');
    setFormOpen(false);
    setSubmitError(null);
    emit('setup.persona_selected', { persona: AccountType.MANAGER });
  }, [emit]);

  const backToType = useCallback(() => {
    setChosenPersona(null);
    setPendingAction(null);
    setSelectedAction(null);
    setFormOpen(false);
    setSubmitError(null);
  }, []);

  const back = useCallback(() => {
    if (effectiveFormOpen) {
      setFormOpen(false);
      setSubmitError(null);
      return;
    }
    if (claim === null) backToType();
  }, [claim, effectiveFormOpen, backToType]);

  const chooseAction = useCallback(
    (action: SetupAction) => {
      setSelectedAction(action);
      emit('setup.action_selected', {
        action,
        ...(effectivePersona ? { persona: effectivePersona } : {}),
      });
      if (action === 'skip') {
        setFormOpen(false);
        return;
      }
      setFormOpen(true);
      setSubmitError(null);
    },
    [effectivePersona, emit],
  );

  // The step's visible choice. A transition's preselection (the join intent, the
  // institution link) outranks the persona's primary: a staff member who asked to
  // join must not open the create form while the join card says it is selected.
  const preselectedAction: SetupAction | null =
    state.step === 'action' ? (state.pendingAction ?? null) : null;

  const next = useCallback(() => {
    const primary: SetupAction = effectivePersona === AccountType.STUDENT ? 'join' : 'create';
    chooseAction(effectiveSelectedAction ?? preselectedAction ?? primary);
  }, [chooseAction, effectivePersona, preselectedAction, effectiveSelectedAction]);

  const submit = useCallback(
    async (action: SetupAction, payload: { token?: string; name?: string }) => {
      // An untyped caller sends no persona on a join: the invitation row answers
      // it, and the schema refuses its absence on every other action.
      const personaFromInvitation = action === 'join' && Boolean(payload.token);
      if (!effectivePersona && !personaFromInvitation) return false;

      const keyForAction =
        idempotencyRef.current?.action === action
          ? idempotencyRef.current.key
          : crypto.randomUUID();
      idempotencyRef.current = { action, key: keyForAction };

      setIsSubmitting(true);
      setSubmitError(null);

      // Capture the first-run hint before the packet completes: the refetched
      // `/setup/state` returns null once the completion marker is written.
      const signupIntent = stateQuery.data?.signupIntent ?? null;

      try {
        const response = await apiPost<SetupFinalizeResponse>('/api/v1/setup/finalize', {
          // A join carrying a token lets the server decide: the invitation row
          // types an untyped caller, and a typed caller keeps the claim the
          // profile holds. A local card picked on the type step must not
          // outrank either (#1877, ADR-0016 §4.5).
          ...(effectivePersona && !personaFromInvitation ? { accountType: effectivePersona } : {}),
          action,
          ...(payload.token ? { join: { token: payload.token } } : {}),
          ...(payload.name ? { create: { name: payload.name } } : {}),
          idempotencyKey: keyForAction,
        });

        idempotencyRef.current = null;
        // The transition is marked before the first `await`: the two refetches
        // below take a round trip each, and the step the caller just left must
        // not paint while they are in flight (#1877).
        setCompletedAt(new Date().toISOString());
        setResponseDestination(response.destination);
        setResponseDoneDestination(
          resolveFinalizeDoneTarget({
            destination: response.destination,
            action,
            persona:
              claim ?? resolvePersonaFromDestination(response.destination) ?? effectivePersona,
            signupIntent,
            setupCompletedAt,
            token,
            intent,
          }),
        );
        setChosenPersona(effectivePersona);
        setFormOpen(false);
        // The accepted token can come from the URL handoff or from the form a
        // bare `?intent=join` visit opens; both spend the intent, so both clear it.
        if (clearsInviteHandoff({ action, intent, token: payload.token ?? token })) {
          setHandoff({ intent: null, token: null });
          // The token this packet just spent must not answer `usable` to a later
          // visit in this session, e.g. Back from Done.
          queryClient.removeQueries({ queryKey: ['invite-token'] });
          // The URL is part of the handoff: drop it here, before the first
          // `await`, so a reload in this window cannot rebuild the spent step.
          dropHandoffFromUrl();
        }

        // The response is the destination; the resolver will produce the same
        // one from the persona for a returning visit with no response.
        await queryClient.invalidateQueries({ queryKey: ['orgs'], refetchType: 'all' });
        invalidateAuthority(queryClient, { refetchPartitioned: false });
        // Read the marker back before the route settles, so a remount inside the
        // session already has the server's completion fact.
        await queryClient.invalidateQueries({ queryKey: ['setup-state'] });
        void refresh();

        // The persona this packet wrote: the claim's, the response's (an untyped
        // accept, ADR-0016 §4.11) or the local pick's.
        const writtenPersona =
          claim ??
          resolvePersonaFromDestination(response.destination) ??
          queryClient.getQueryData<SetupStateResponse>(['setup-state'])?.accountType ??
          null;

        if (claim === null && writtenPersona && !personaCompletedRef.current) {
          personaCompletedRef.current = true;
          emit('setup.persona_completed', { persona: writtenPersona });
        }

        if (!completedRef.current) {
          completedRef.current = true;
          emit('setup.completed', {
            action,
            ...(writtenPersona ? { persona: writtenPersona } : {}),
          });
        }

        if (action === 'join') {
          emit('setup.join_completed', {
            ...(writtenPersona ? { persona: writtenPersona } : {}),
          });
        } else if (action === 'create') {
          emit('setup.create_completed', {
            ...(writtenPersona ? { persona: writtenPersona } : {}),
          });
        }

        return response;
      } catch (error) {
        const failure = classifySetupError(error);
        setSubmitError(failure);
        if (action === 'join') {
          emit('setup.join_failed', { reason: setupFailureReason(failure) });
        } else if (action === 'create') {
          emit('setup.create_failed', { reason: setupFailureReason(failure) });
        }
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      claim,
      effectivePersona,
      emit,
      intent,
      queryClient,
      refresh,
      setupCompletedAt,
      stateQuery.data?.signupIntent,
      token,
    ],
  );

  const submitJoin = useCallback(
    (inviteToken: string) => submit('join', { token: inviteToken }),
    [submit],
  );

  const submitCreate = useCallback((name: string) => submit('create', { name }), [submit]);

  const skip = useCallback(() => submit('skip', {}), [submit]);

  const signOut = useCallback(async () => {
    try {
      await fetch('/api/v1/auth/logout', { method: 'POST' });
    } finally {
      window.location.assign('/login');
    }
  }, []);

  /**
   * The refresh state's one action (ADR-0016 §4.3). The route mints a token that
   * carries the row's persona and writes the new cookie; the re-read after it is
   * what lets the resolver advance to the step the row and claim now agree on.
   * No persona is written: the account already holds it.
   */
  const refreshClaim = useCallback(async () => {
    setIsRefreshing(true);
    setRefreshFailed(false);
    try {
      await apiPost('/api/v1/setup/session/refresh', {});
      await refresh();
      // The untyped session cached a 401 on `['orgs']`. Reset drops that error
      // at once (invalidate keeps it until a refetch succeeds) and refetches the
      // query still observed by this mounted shell.
      await queryClient.resetQueries({ queryKey: ['orgs'] });
      await queryClient.invalidateQueries({ queryKey: ['setup-state'] });
    } catch {
      // `503` and any other failure keep the state recoverable: retry, or sign out.
      setRefreshFailed(true);
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient, refresh]);

  const destination: SetupDoneDestination | null = resolveDoneDestination(
    responseDestination,
    state,
    responseDoneDestination,
  );

  return {
    user,
    state,
    progress,
    destination,
    claim,
    persona: effectivePersona,
    selectedAction: effectiveSelectedAction,
    formOpen: effectiveFormOpen,
    submitError,
    isSubmitting,
    selectPersona,
    selectInstitution,
    backToType,
    back,
    chooseAction,
    next,
    submitJoin,
    submitCreate,
    skip,
    signOut,
    refreshClaim,
    isRefreshing,
    refreshFailed,
    retry: () => {
      void stateQuery.refetch();
      void refetchOrgs();
    },
    intentToken: token,
    clearError: () => setSubmitError(null),
    goToDestination: () => {
      if (destination) router.replace(destination);
    },
  };
}
