import { AccountType } from '@studiq/authz';
import { describe, expect, it } from 'vitest';
import {
  resolveDoneDestination,
  resolveFinalizeDoneTarget,
  resolvePersonaFromDestination,
  resolveSetupProgress,
  resolveSetupState,
  SETUP_PROGRESS_TOTAL,
  shouldEmitSetupStarted,
  type SetupStateInput,
} from '@/lib/setup';

function input(overrides: Partial<SetupStateInput> = {}): SetupStateInput {
  return {
    accountType: AccountType.STUDENT,
    rowAccountType: null,
    orgsCount: 0,
    isPending: false,
    isFetching: false,
    isError: false,
    setupCompletedAt: null,
    origin: 'first-run',
    ...overrides,
  };
}

/**
 * The §4.1 table in one matrix: every persona and every org-list status resolves
 * to exactly one step. The historical defects this pins are named in the titles:
 * #305 (a refetch deciding on cached data) and a failed read collapsing into an
 * empty list.
 */
describe('resolveSetupState', () => {
  describe('org list', () => {
    it('waits while the org list has no answer', () => {
      expect(resolveSetupState(input({ isPending: true }))).toMatchObject({ step: 'loading' });
    });

    it('waits while a refetch is in flight, even with memberships cached', () => {
      expect(resolveSetupState(input({ isFetching: true, orgsCount: 2 }))).toMatchObject({
        step: 'loading',
      });
    });

    it('answers an org-list error instead of an empty list', () => {
      expect(resolveSetupState(input({ isError: true, orgsCount: 0 }))).toMatchObject({
        step: 'error',
        reason: 'orgs',
      });
    });

    it('answers an org-list error even with memberships cached', () => {
      expect(resolveSetupState(input({ isError: true, orgsCount: 3 }))).toMatchObject({
        step: 'error',
        reason: 'orgs',
      });
    });

    it('answers the org-list error before the completion marker', () => {
      expect(
        resolveSetupState(input({ isError: true, setupCompletedAt: '2026-12-07T10:00:00Z' })),
      ).toMatchObject({ step: 'error', reason: 'orgs' });
    });
  });

  describe('untyped', () => {
    it('sends an untyped account to the type step', () => {
      expect(resolveSetupState(input({ accountType: null }))).toMatchObject({ step: 'type' });
    });

    it('sends an untyped account with memberships to the type step', () => {
      expect(resolveSetupState(input({ accountType: null, orgsCount: 2 }))).toMatchObject({
        step: 'type',
      });
    });

    it('sends an untyped account to the type step while the org list has no answer', () => {
      expect(resolveSetupState(input({ accountType: null, isPending: true }))).toMatchObject({
        step: 'type',
      });
    });

    it('sends an untyped account to the type step while a refetch is in flight', () => {
      expect(resolveSetupState(input({ accountType: null, isFetching: true }))).toMatchObject({
        step: 'type',
      });
    });

    it('sends an untyped account to the type step when the org list errored', () => {
      expect(resolveSetupState(input({ accountType: null, isError: true }))).toMatchObject({
        step: 'type',
      });
    });

    it('sends an untyped invitation token to the join action without a persona', () => {
      expect(
        resolveSetupState(input({ accountType: null, intent: 'join', token: 'invite-token' })),
      ).toMatchObject({
        step: 'action',
        persona: null,
        actions: ['join'],
        pendingAction: 'join',
      });
    });

    it('keeps the join action when an untyped invitation passed another action', () => {
      expect(
        resolveSetupState(
          input({
            accountType: null,
            intent: 'join',
            token: 'invite-token',
            pendingAction: 'create',
          }),
        ),
      ).toMatchObject({
        step: 'action',
        persona: null,
        actions: ['join'],
        pendingAction: 'join',
      });
    });

    it('sends an untyped join intent without a token to the type step first', () => {
      expect(resolveSetupState(input({ accountType: null, intent: 'join' }))).toMatchObject({
        step: 'type',
      });
    });

    it('sends an untyped join intent with an empty token to the type step first', () => {
      expect(
        resolveSetupState(input({ accountType: null, intent: 'join', token: '' })),
      ).toMatchObject({ step: 'type' });
    });
  });

  describe('student', () => {
    it('offers join and skip to a student without a space', () => {
      expect(resolveSetupState(input({ accountType: AccountType.STUDENT }))).toMatchObject({
        step: 'action',
        persona: AccountType.STUDENT,
        actions: ['join', 'skip'],
      });
    });

    it('sends a student with a membership to /app', () => {
      expect(
        resolveSetupState(input({ accountType: AccountType.STUDENT, orgsCount: 1 })),
      ).toMatchObject({ step: 'done', destination: '/app' });
    });

    it('offers the action again on a return visit after a skip', () => {
      expect(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, orgsCount: 0, origin: 'returning' }),
        ),
      ).toMatchObject({ step: 'action', actions: ['join', 'skip'] });
    });

    it('sends a completed student without a space to /app', () => {
      expect(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, setupCompletedAt: '2026-12-07T10:00:00Z' }),
        ),
      ).toMatchObject({ step: 'done', destination: '/app' });
    });
  });

  describe('educator', () => {
    it('offers create and join to an educator without a space', () => {
      expect(resolveSetupState(input({ accountType: AccountType.EDUCATOR }))).toMatchObject({
        step: 'action',
        persona: AccountType.EDUCATOR,
        actions: ['create', 'join'],
      });
    });

    it('sends an educator with a membership to /edu', () => {
      expect(
        resolveSetupState(input({ accountType: AccountType.EDUCATOR, orgsCount: 1 })),
      ).toMatchObject({ step: 'done', destination: '/edu' });
    });

    it('gives a completed educator without a space the action step', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            origin: 'returning',
          }),
        ),
      ).toMatchObject({
        step: 'action',
        persona: AccountType.EDUCATOR,
        actions: ['create', 'join'],
        origin: 'returning',
      });
    });

    it('sends a completed educator with a space to /edu', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            orgsCount: 1,
            setupCompletedAt: '2026-12-07T10:00:00Z',
          }),
        ),
      ).toMatchObject({ step: 'done', destination: '/edu' });
    });

    it('gives a completed educator with a spent token and no space the action step', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            intent: 'join',
            token: 'spent-token',
            inviteTokenState: 'spent',
          }),
        ),
      ).toMatchObject({
        step: 'action',
        persona: AccountType.EDUCATOR,
        actions: ['create', 'join'],
      });
    });
  });

  describe('manager', () => {
    it('offers create and join to a manager without a space', () => {
      expect(resolveSetupState(input({ accountType: AccountType.MANAGER }))).toMatchObject({
        step: 'action',
        persona: AccountType.MANAGER,
        actions: ['create', 'join'],
      });
    });

    it('sends a manager with a membership to /manage', () => {
      expect(
        resolveSetupState(input({ accountType: AccountType.MANAGER, orgsCount: 2 })),
      ).toMatchObject({ step: 'done', destination: '/manage' });
    });

    it('gives a completed manager without a space the action step', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.MANAGER,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            origin: 'returning',
          }),
        ),
      ).toMatchObject({
        step: 'action',
        persona: AccountType.MANAGER,
        actions: ['create', 'join'],
        origin: 'returning',
      });
    });
  });

  describe('join intent', () => {
    it('shows only the join action to a member who asked to join another space', () => {
      expect(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, orgsCount: 1, intent: 'join' }),
        ),
      ).toMatchObject({
        step: 'action',
        persona: AccountType.STUDENT,
        actions: ['join'],
        pendingAction: 'join',
      });
    });

    it('shows the join action to a completed account that carries the join intent', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            orgsCount: 1,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            intent: 'join',
          }),
        ),
      ).toMatchObject({ step: 'action', persona: AccountType.EDUCATOR, actions: ['join'] });
    });

    it('answers Done for a completed run whose URL still carries a spent token', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            orgsCount: 1,
            setupCompletedAt: '2026-12-10T11:00:00Z',
            intent: 'join',
            token: 'spent-token',
            inviteTokenState: 'spent',
          }),
        ),
      ).toMatchObject({ step: 'done', destination: '/edu' });
    });

    it('keeps the join action for a completed account carrying a fresh token', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.STUDENT,
            orgsCount: 1,
            setupCompletedAt: '2026-12-10T11:00:00Z',
            intent: 'join',
            token: 'fresh-token',
            inviteTokenState: 'usable',
          }),
        ),
      ).toMatchObject({ step: 'action', persona: AccountType.STUDENT, actions: ['join'] });
    });

    it('waits while a completed account’s token has no state yet', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            orgsCount: 1,
            setupCompletedAt: '2026-12-10T11:00:00Z',
            intent: 'join',
            token: 'unknown-token',
          }),
        ),
      ).toMatchObject({ step: 'loading' });
    });

    it('keeps the join action for an incomplete account carrying a spent token', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.STUDENT,
            intent: 'join',
            token: 'spent-token',
          }),
        ),
      ).toMatchObject({ step: 'action', actions: ['join'] });
    });

    it('preselects the create action passed by the institution transition', () => {
      expect(
        resolveSetupState(input({ accountType: AccountType.MANAGER, pendingAction: 'create' })),
      ).toMatchObject({
        step: 'action',
        actions: ['create', 'join'],
        pendingAction: 'create',
      });
    });

    it('keeps the join intent preselected when the caller passed another action', () => {
      expect(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, intent: 'join', pendingAction: 'create' }),
        ),
      ).toMatchObject({ step: 'action', actions: ['join'], pendingAction: 'join' });
    });
  });
});

describe('resolveSetupProgress', () => {
  it('counts one completed step on the persona step of a first run', () => {
    expect(resolveSetupProgress(resolveSetupState(input({ accountType: null })))).toEqual({
      completed: 1,
      total: 3,
    });
  });

  it('counts two completed steps on the action step of a first run', () => {
    expect(
      resolveSetupProgress(resolveSetupState(input({ accountType: AccountType.EDUCATOR }))),
    ).toEqual({ completed: 2, total: SETUP_PROGRESS_TOTAL });
  });

  it('counts the last step when a first run already has a space', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(input({ accountType: AccountType.STUDENT, orgsCount: 1 })),
      ),
    ).toEqual({ completed: 3, total: SETUP_PROGRESS_TOTAL });
  });

  it('returns no count outside a first run', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(input({ accountType: AccountType.STUDENT, origin: 'returning' })),
      ),
    ).toBeNull();
  });

  it('returns no count once setup is complete', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, setupCompletedAt: '2026-12-07T10:00:00Z' }),
        ),
      ),
    ).toBeNull();
  });

  it('returns no count on the returning action step of a completed staff account', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            origin: 'returning',
          }),
        ),
      ),
    ).toBeNull();
  });

  it('returns no count once setup is complete during a join intent', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(
          input({
            accountType: AccountType.STUDENT,
            orgsCount: 1,
            setupCompletedAt: '2026-12-07T10:00:00Z',
            intent: 'join',
          }),
        ),
      ),
    ).toBeNull();
  });

  it('returns no count while the org list loads', () => {
    expect(resolveSetupProgress(resolveSetupState(input({ isPending: true })))).toBeNull();
  });

  it('returns no count for an org-list error', () => {
    expect(resolveSetupProgress(resolveSetupState(input({ isError: true })))).toBeNull();
  });

  it('returns no count for the session-refresh state', () => {
    expect(
      resolveSetupProgress(
        resolveSetupState(input({ accountType: null, rowAccountType: AccountType.EDUCATOR })),
      ),
    ).toBeNull();
  });
});

describe('the unknown claim (R3)', () => {
  it('waits instead of painting the type step while /auth/me has no answer', () => {
    expect(
      resolveSetupState(input({ accountType: AccountType.EDUCATOR, isAuthPending: true })),
    ).toMatchObject({ step: 'loading' });
  });

  it('waits for an untyped-looking caller too, because the claim is not known yet', () => {
    expect(resolveSetupState(input({ accountType: null, isAuthPending: true }))).toMatchObject({
      step: 'loading',
    });
  });
});

describe('the row and the claim (ADR-0016 §4.3)', () => {
  it('asks for a refresh when the row is typed and the token carries no claim', () => {
    expect(
      resolveSetupState(input({ accountType: null, rowAccountType: AccountType.EDUCATOR })),
    ).toMatchObject({ step: 'refresh' });
  });

  it('asks for a refresh when the row and the claim name different personas', () => {
    expect(
      resolveSetupState(
        input({ accountType: AccountType.EDUCATOR, rowAccountType: AccountType.STUDENT }),
      ),
    ).toMatchObject({ step: 'refresh' });

    expect(
      resolveSetupState(
        input({ accountType: AccountType.STUDENT, rowAccountType: AccountType.EDUCATOR }),
      ),
    ).toMatchObject({ step: 'refresh' });
  });

  it('does not let a typed row stand in for a missing claim', () => {
    const state = resolveSetupState(
      input({ accountType: null, rowAccountType: AccountType.EDUCATOR, orgsCount: 1 }),
    );

    expect(state.step).toBe('refresh');
  });

  it('advances on a typed claim when the row has no persona', () => {
    expect(
      resolveSetupState(input({ accountType: AccountType.EDUCATOR, rowAccountType: null })),
    ).toMatchObject({ step: 'action', persona: AccountType.EDUCATOR });
  });

  it('waits for the row before it judges a mismatch', () => {
    expect(
      resolveSetupState(
        input({ accountType: null, rowAccountType: AccountType.EDUCATOR, isRowPending: true }),
      ),
    ).toMatchObject({ step: 'loading' });
  });

  it('keeps every step of a claim that equals the row', () => {
    expect(
      resolveSetupState(
        input({
          accountType: AccountType.STUDENT,
          rowAccountType: AccountType.STUDENT,
          setupCompletedAt: '2026-12-07T10:00:00Z',
        }),
      ),
    ).toMatchObject({ step: 'done', destination: '/app' });

    expect(resolveSetupState(input({ accountType: null, rowAccountType: null }))).toMatchObject({
      step: 'type',
    });
  });

  it('does not flicker into refresh for the packet this tab just sent', () => {
    // The row read has not landed yet, so it still reports no persona. The
    // response persona the packet returned is the effective claim (criterion 7).
    expect(
      resolveSetupState(
        input({
          accountType: AccountType.EDUCATOR,
          rowAccountType: null,
          orgsCount: 1,
          setupCompletedAt: '2026-12-12T10:00:00Z',
          origin: 'returning',
        }),
      ),
    ).toMatchObject({ step: 'done', destination: '/edu' });
  });
});

describe('resolveDoneDestination', () => {
  const done = resolveSetupState(input({ accountType: AccountType.STUDENT, orgsCount: 1 }));

  it('takes the server response when the run just finished', () => {
    expect(resolveDoneDestination('/manage', done)).toBe('/manage');
  });

  it('falls back to the resolver for a returning visit with no response', () => {
    expect(resolveDoneDestination(null, done)).toBe('/app');
  });

  it('answers null away from the done step', () => {
    expect(
      resolveDoneDestination(null, resolveSetupState(input({ accountType: AccountType.STUDENT }))),
    ).toBeNull();
  });

  it('ignores a response while the step is not done', () => {
    expect(
      resolveDoneDestination(
        '/manage',
        resolveSetupState(input({ accountType: AccountType.STUDENT })),
      ),
    ).toBeNull();
  });
});

describe('resolvePersonaFromDestination', () => {
  it('reads the persona back from the destination the finalize packet answered', () => {
    expect(resolvePersonaFromDestination('/app')).toBe(AccountType.STUDENT);
    expect(resolvePersonaFromDestination('/edu')).toBe(AccountType.EDUCATOR);
    expect(resolvePersonaFromDestination('/manage')).toBe(AccountType.MANAGER);
  });

  it('answers null before a response lands', () => {
    expect(resolvePersonaFromDestination(null)).toBeNull();
  });

  it('round-trips with the resolver’s own destination for every persona', () => {
    for (const persona of [AccountType.STUDENT, AccountType.EDUCATOR, AccountType.MANAGER]) {
      const destination = resolveDoneDestination(
        null,
        resolveSetupState(input({ accountType: persona, orgsCount: 1 })),
      );
      expect(resolvePersonaFromDestination(destination)).toBe(persona);
    }
  });
});

describe('shouldEmitSetupStarted', () => {
  const firstRun = {
    authResolved: true,
    stateResolved: true,
    origin: 'first-run' as const,
    setupCompletedAt: null,
  };

  it('fires on the first render of a gated first run', () => {
    expect(shouldEmitSetupStarted(firstRun)).toBe(true);
  });

  it('does not fire before the state read settles', () => {
    expect(shouldEmitSetupStarted({ ...firstRun, stateResolved: false })).toBe(false);
  });

  it('does not fire before auth resolves', () => {
    expect(shouldEmitSetupStarted({ ...firstRun, authResolved: false })).toBe(false);
  });

  it('does not fire for a completed account whose marker arrives late', () => {
    expect(shouldEmitSetupStarted({ ...firstRun, setupCompletedAt: '2026-12-07T10:00:00Z' })).toBe(
      false,
    );
  });

  it('does not fire for an invitation intent', () => {
    expect(shouldEmitSetupStarted({ ...firstRun, origin: 'intent' })).toBe(false);
  });
});

describe('sign-up intent hint (#1192, addendum r1)', () => {
  describe('type step mark', () => {
    it('marks the institution link for university-plan', () => {
      expect(
        resolveSetupState(input({ accountType: null, signupIntent: 'university-plan' })),
      ).toMatchObject({ step: 'type', preselect: 'institution' });
    });

    it.each(['start-learning', 'start-quiz', 'free-plan', 'premium-plan', 'plan:plus', null])(
      'does not mark the type step for %s',
      (signupIntent) => {
        const state = resolveSetupState(input({ accountType: null, signupIntent }));
        expect(state).toMatchObject({ step: 'type' });
        expect(state).not.toHaveProperty('preselect');
      },
    );

    it('suppresses the mark when an invitation token is present', () => {
      const state = resolveSetupState(
        input({ accountType: null, signupIntent: 'university-plan', token: 'invite-token' }),
      );
      expect(state).toMatchObject({ step: 'type' });
      expect(state).not.toHaveProperty('preselect');
    });

    it('suppresses the mark for a join intent', () => {
      const state = resolveSetupState(
        input({ accountType: null, signupIntent: 'university-plan', intent: 'join' }),
      );
      expect(state).toMatchObject({ step: 'type' });
      expect(state).not.toHaveProperty('preselect');
    });

    it('ignores the mark once setup is complete', () => {
      const state = resolveSetupState(
        input({
          accountType: null,
          signupIntent: 'university-plan',
          setupCompletedAt: '2026-12-25T10:00:00Z',
        }),
      );
      expect(state).toMatchObject({ step: 'type' });
      expect(state).not.toHaveProperty('preselect');
    });
  });

  describe('done destination', () => {
    const PURCHASE = ['premium-plan', 'university-plan', 'plan:plus'] as const;

    it.each([
      [AccountType.STUDENT, '/app/upgrade'],
      [AccountType.EDUCATOR, '/edu/upgrade'],
      [AccountType.MANAGER, '/manage/upgrade'],
    ])('sends a %s with a purchase intent to %s', (accountType, upgrade) => {
      for (const signupIntent of PURCHASE) {
        expect(resolveSetupState(input({ accountType, orgsCount: 1, signupIntent }))).toMatchObject(
          {
            step: 'done',
            destination: DESTINATION_BY_PERSONA[accountType],
            doneDestination: upgrade,
          },
        );
      }
    });

    it('keeps the student quiz target for start-quiz', () => {
      expect(
        resolveSetupState(
          input({ accountType: AccountType.STUDENT, orgsCount: 1, signupIntent: 'start-quiz' }),
        ),
      ).toMatchObject({ step: 'done', destination: '/app', doneDestination: '/app/study/quiz' });
    });

    it.each([AccountType.EDUCATOR, AccountType.MANAGER])(
      'keeps the home for a non-student with start-quiz (%s)',
      (accountType) => {
        expect(
          resolveSetupState(input({ accountType, orgsCount: 1, signupIntent: 'start-quiz' })),
        ).toMatchObject({
          step: 'done',
          doneDestination: DESTINATION_BY_PERSONA[accountType],
        });
      },
    );

    it.each(['free-plan', 'start-learning', 'plan:free'])(
      'keeps the home for %s',
      (signupIntent) => {
        expect(
          resolveSetupState(
            input({ accountType: AccountType.STUDENT, orgsCount: 1, signupIntent }),
          ),
        ).toMatchObject({ step: 'done', destination: '/app', doneDestination: '/app' });
      },
    );

    it('suppresses a purchase override when an invitation token is present', () => {
      expect(
        resolveSetupState(
          input({
            accountType: AccountType.EDUCATOR,
            orgsCount: 1,
            signupIntent: 'university-plan',
            token: 'invite-token',
          }),
        ),
      ).toMatchObject({ step: 'done', doneDestination: '/edu' });
    });

    it('ignores the hint on a completed returning visit', () => {
      for (const signupIntent of ['start-quiz', 'premium-plan', 'plan:plus'] as const) {
        expect(
          resolveSetupState(
            input({
              accountType: AccountType.STUDENT,
              orgsCount: 1,
              setupCompletedAt: '2026-12-25T10:00:00Z',
              signupIntent,
            }),
          ),
        ).toMatchObject({ step: 'done', destination: '/app', doneDestination: '/app' });
      }
    });
  });

  describe('resolveFinalizeDoneTarget', () => {
    const base = {
      destination: '/app' as const,
      action: 'skip' as const,
      persona: AccountType.STUDENT,
      signupIntent: null,
      setupCompletedAt: null,
      token: null,
      intent: null,
    };

    it.each([
      [AccountType.STUDENT, 'premium-plan', '/app', '/app/upgrade'],
      [AccountType.STUDENT, 'university-plan', '/app', '/app/upgrade'],
      [AccountType.STUDENT, 'plan:plus', '/app', '/app/upgrade'],
      [AccountType.EDUCATOR, 'premium-plan', '/edu', '/edu/upgrade'],
      [AccountType.EDUCATOR, 'university-plan', '/edu', '/edu/upgrade'],
      [AccountType.EDUCATOR, 'plan:plus', '/edu', '/edu/upgrade'],
      [AccountType.MANAGER, 'premium-plan', '/manage', '/manage/upgrade'],
      [AccountType.MANAGER, 'university-plan', '/manage', '/manage/upgrade'],
      [AccountType.MANAGER, 'plan:plus', '/manage', '/manage/upgrade'],
    ] as const)('%s with %s leaves %s for %s', (persona, signupIntent, destination, expected) => {
      expect(
        resolveFinalizeDoneTarget({
          ...base,
          destination,
          persona,
          action: persona === AccountType.STUDENT ? 'skip' : 'create',
          signupIntent,
        }),
        `${persona} ${signupIntent}`,
      ).toBe(expected);
    });

    it.each([
      [AccountType.STUDENT, '/app', '/app/study/quiz'],
      [AccountType.EDUCATOR, '/edu', '/edu'],
      [AccountType.MANAGER, '/manage', '/manage'],
      [AccountType.EDUCATOR, '/app', '/app'],
      [AccountType.MANAGER, '/app', '/app'],
    ] as const)('with start-quiz, %s from %s lands on %s', (persona, destination, expected) => {
      expect(
        resolveFinalizeDoneTarget({
          ...base,
          destination,
          persona,
          action: persona === AccountType.STUDENT ? 'skip' : 'create',
          signupIntent: 'start-quiz',
        }),
      ).toBe(expected);
    });

    it.each(['free-plan', 'start-learning', 'plan:free'])(
      'keeps the home for %s',
      (signupIntent) => {
        expect(resolveFinalizeDoneTarget({ ...base, signupIntent })).toBe('/app');
      },
    );

    it('keeps the home for a join packet with a purchase intent', () => {
      expect(
        resolveFinalizeDoneTarget({
          ...base,
          action: 'join',
          signupIntent: 'plan:plus',
        }),
      ).toBe('/app');
    });

    it('keeps the home when an invitation token or join intent is present', () => {
      expect(
        resolveFinalizeDoneTarget({ ...base, signupIntent: 'plan:plus', token: 'invite-token' }),
      ).toBe('/app');
      expect(
        resolveFinalizeDoneTarget({ ...base, signupIntent: 'plan:plus', intent: 'join' }),
      ).toBe('/app');
    });

    it('keeps the home once the setup marker is written', () => {
      expect(
        resolveFinalizeDoneTarget({
          ...base,
          signupIntent: 'premium-plan',
          setupCompletedAt: '2026-12-25T10:00:00Z',
        }),
      ).toBe('/app');
    });
  });

  it('keeps the captured Done target across the local completion marker', () => {
    const done = resolveSetupState(
      input({
        accountType: AccountType.STUDENT,
        setupCompletedAt: '2026-12-25T10:00:00Z',
        signupIntent: null,
      }),
    );
    expect(done).toMatchObject({ step: 'done', doneDestination: '/app' });
    expect(resolveDoneDestination('/app', done, '/app/study/quiz')).toBe('/app/study/quiz');
    expect(resolveDoneDestination('/app', done, '/app/upgrade')).toBe('/app/upgrade');
  });
});

const DESTINATION_BY_PERSONA: Record<AccountType, '/app' | '/edu' | '/manage'> = {
  [AccountType.STUDENT]: '/app',
  [AccountType.EDUCATOR]: '/edu',
  [AccountType.MANAGER]: '/manage',
};
