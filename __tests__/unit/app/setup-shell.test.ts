import { AccountType } from '@studiq/authz';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SetupPage from '@/app/(frontend)/(setup)/setup/page';
import { SetupRefresh } from '@/components/setup/setup-refresh';
import { useSetupFlow } from '@/hooks/use-setup-flow';
import { ApiError } from '@/lib/api';
import { isRecord } from '@/lib/unknown-value';
import pl from '@/i18n/messages/pl.json';

/**
 * The served shell's two contracts that a resolver test cannot see:
 *
 * - the rail paints no first-run sentence while the claim is unknown or the
 *   org read failed, and its status element is the only `status` region;
 * - selecting a persona is a local transition and one events call, never a
 *   setup write.
 *
 * `react-dom/server` runs the component body but not effects or re-renders, so
 * the hook's callbacks are captured from one render and called directly.
 */

const api = vi.hoisted(() => ({
  get: vi.fn<(url: string) => Promise<unknown>>(),
  post: vi.fn<(url: string, body?: unknown) => Promise<unknown>>(),
  auth: { isLoading: true, user: null as { app_metadata: Record<string, unknown> } | null },
  // The verified token claim (`/auth/me`) and the row (`/setup/state`) are
  // separate answers now, so each test sets both.
  claim: null as string | null,
  row: null as string | null,
  completedAt: null as string | null,
  signupIntent: null as string | null,
  orgs: { isPending: false, isFetching: false, isError: false },
  // The URL the shell arrives with, e.g. `intent=join` from the org switcher.
  search: '',
  // The session re-read the refresh control must trigger: a repaired cookie is
  // only an advance if the shell asks `/auth/me` again.
  refresh: vi.fn<() => Promise<void>>(),
}));

function isEvent(body: unknown, event: string): boolean {
  return typeof body === 'object' && body !== null && 'event' in body && body.event === event;
}

function emittedEvents(): Record<string, unknown>[] {
  return api.post.mock.calls.flatMap(([url, body]) =>
    url === '/api/v1/setup/events' && isRecord(body) ? [body] : [],
  );
}

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiGet: api.get, apiPost: api.post };
});

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({
    user: api.auth.user,
    session: null,
    claimedAccountType: api.claim,
    isLoading: api.auth.isLoading,
    refresh: api.refresh,
  }),
}));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({
    orgs: [],
    isPending: api.orgs.isPending,
    isFetching: api.orgs.isFetching,
    isError: api.orgs.isError,
    refetch: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(api.search),
}));

let captured: ReturnType<typeof useSetupFlow> | null = null;
let renderedClient: QueryClient | null = null;

function Probe() {
  captured = useSetupFlow();
  return null;
}

function render(
  ui: ReturnType<typeof createElement>,
  invitePreview?: { token: string; error: unknown },
): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } },
  });
  client.setQueryData(['setup-state'], {
    accountType: api.row,
    setupCompletedAt: api.completedAt,
    signupIntent: api.signupIntent,
  });
  if (invitePreview) {
    const query = client.getQueryCache().build(client, {
      queryKey: ['invite-token', invitePreview.token],
    });
    query.setState({
      status: 'error',
      error: invitePreview.error,
      errorUpdatedAt: Date.now(),
      errorUpdateCount: 1,
      fetchStatus: 'idle',
    });
  }
  renderedClient = client;
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'pl', messages: pl, timeZone: 'UTC' },
      createElement(QueryClientProvider, { client }, ui),
    ),
  );
}

function countOutputs(markup: string): number {
  return markup.split('<output').length - 1;
}

function lastClient(): QueryClient {
  if (!renderedClient) throw new Error('render() must run before a client is read');
  return renderedClient;
}

/** The action each `setup.action_selected` event reported, in order. */
function chosenActions(): unknown[] {
  return api.post.mock.calls.flatMap(([url, body]) => {
    if (url !== '/api/v1/setup/events' || !isEvent(body, 'setup.action_selected')) return [];
    if (typeof body !== 'object' || body === null || !('action' in body)) return [];
    return [body.action];
  });
}

const TYPED = { app_metadata: { account_type: AccountType.EDUCATOR } };

beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockImplementation((url: string) =>
    url === '/api/v1/setup/finalize'
      ? Promise.resolve({ destination: '/edu', organizationId: 'org-1' })
      : Promise.resolve({}),
  );
  api.auth.isLoading = false;
  api.auth.user = TYPED;
  api.claim = AccountType.EDUCATOR;
  api.row = AccountType.EDUCATOR;
  api.completedAt = null;
  api.signupIntent = null;
  api.orgs.isPending = false;
  api.orgs.isFetching = false;
  api.orgs.isError = false;
  api.search = '';
  api.refresh.mockResolvedValue(undefined);
  captured = null;
  renderedClient = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the rail status', () => {
  it('announces nothing until the claim resolves, and leaves one status region', () => {
    api.auth.isLoading = true;

    const markup = render(createElement(SetupPage));

    expect(markup).not.toContain('Konto utworzone');
    expect(countOutputs(markup)).toBe(1);
    expect(markup).toContain('aria-busy="true"');
  });

  it('states the failure on a failed org read instead of the first-run sentence', () => {
    api.orgs.isError = true;

    const markup = render(createElement(SetupPage));

    expect(markup).not.toContain('Konto utworzone');
    expect(markup).toContain('Nie udało się wczytać.');
    expect(countOutputs(markup)).toBe(1);
  });
});

describe('useSetupFlow', () => {
  it('waits for the auth claim before it leaves the loading step', () => {
    api.auth.isLoading = true;
    render(createElement(Probe));
    expect(captured?.state.step).toBe('loading');

    api.auth.isLoading = false;
    render(createElement(Probe));
    expect(captured?.state.step).toBe('action');
  });

  it('selects a persona locally and only sends the events call', () => {
    api.auth.user = { app_metadata: {} };
    api.claim = null;
    api.row = null;
    render(createElement(Probe));

    captured?.selectPersona(AccountType.STUDENT);

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/api/v1/setup/events', {
      event: 'setup.persona_selected',
      persona: AccountType.STUDENT,
    });
    expect(captured?.claim).toBeNull();
  });

  it('takes the action a tokenless join intent preselects for staff', () => {
    api.claim = AccountType.MANAGER;
    api.row = AccountType.MANAGER;
    api.search = 'intent=join';
    render(createElement(Probe));

    expect(captured?.state).toMatchObject({
      step: 'action',
      actions: ['join'],
      pendingAction: 'join',
    });
    expect(captured?.selectedAction).toBeNull();

    captured?.next();

    expect(chosenActions()).toEqual(['join']);
  });

  it('drops a bare join intent when the form accepts a code', async () => {
    api.claim = AccountType.MANAGER;
    api.row = AccountType.MANAGER;
    api.search = 'intent=join';
    render(createElement(Probe));
    const replaceState = vi.fn();
    vi.stubGlobal('window', { history: { state: {}, replaceState } });

    await captured?.submitJoin('CODE-1');

    expect(replaceState).toHaveBeenCalledWith({}, '', '/setup');
  });

  it('emits setup.completed once across repeated confirms', async () => {
    render(createElement(Probe));

    await captured?.submitCreate('Klasa');
    await captured?.submitCreate('Klasa');

    const completions = api.post.mock.calls.filter(
      ([url, body]) => url === '/api/v1/setup/events' && isEvent(body, 'setup.completed'),
    );
    expect(completions).toHaveLength(1);
  });

  it('waits on the org read before choosing the action step for a completed staff account', () => {
    api.completedAt = '2026-12-07T10:00:00Z';
    api.orgs.isPending = true;
    render(createElement(Probe));
    expect(captured?.state.step).toBe('loading');

    api.orgs.isPending = false;
    render(createElement(Probe));
    expect(captured?.state).toMatchObject({
      step: 'action',
      persona: AccountType.EDUCATOR,
      actions: ['create', 'join'],
      origin: 'returning',
    });
    expect(captured?.progress).toBeNull();

    api.orgs.isError = true;
    render(createElement(Probe));
    expect(captured?.state).toMatchObject({ step: 'error', reason: 'orgs' });
  });

  it('keeps Done for a completed student while the org read is pending', () => {
    api.claim = AccountType.STUDENT;
    api.row = AccountType.STUDENT;
    api.completedAt = '2026-12-07T10:00:00Z';
    api.orgs.isPending = true;
    render(createElement(Probe));

    expect(captured?.state).toMatchObject({ step: 'done', destination: '/app' });
  });

  it('shows the returning action step without the spent join form for a completed staff account', () => {
    const token = 'spent-token-value';
    api.claim = AccountType.EDUCATOR;
    api.row = AccountType.EDUCATOR;
    api.completedAt = '2026-12-07T10:00:00Z';
    api.search = `intent=join&token=${token}`;
    const invitePreview = { token, error: new ApiError('GONE', 410) };

    const markup = render(createElement(SetupPage), invitePreview);

    expect(markup).toContain(pl.Setup.action.staff_title);
    expect(markup).not.toContain(pl.Setup.join.title);
    expect(markup).not.toContain('id="setup-invite-code"');
    expect(markup).not.toContain(`value="${token}"`);
    expect(markup).not.toContain(pl.Setup.join.already_used);
    expect(markup).not.toContain('aria-disabled="true"');
  });

  it('clears the spent handoff selection on the returning staff action step', () => {
    const token = 'spent-token-value';
    api.claim = AccountType.EDUCATOR;
    api.row = AccountType.EDUCATOR;
    api.completedAt = '2026-12-07T10:00:00Z';
    api.search = `intent=join&token=${token}`;
    render(createElement(Probe), { token, error: new ApiError('GONE', 410) });

    expect(captured?.state).toMatchObject({
      step: 'action',
      persona: AccountType.EDUCATOR,
      actions: ['create', 'join'],
    });
    expect(captured?.selectedAction).toBeNull();
    expect(captured?.formOpen).toBe(false);
  });

  it('keeps the spent join form for an incomplete account', () => {
    const token = 'spent-token-value';
    api.claim = AccountType.STUDENT;
    api.row = AccountType.STUDENT;
    api.completedAt = null;
    api.search = `intent=join&token=${token}`;

    const markup = render(createElement(SetupPage), { token, error: new ApiError('GONE', 410) });

    expect(markup).toContain(pl.Setup.join.title);
    expect(markup).toContain(`value="${token}"`);
  });

  it('keeps Done for a completed student carrying a spent token', () => {
    const token = 'spent-token-value';
    api.claim = AccountType.STUDENT;
    api.row = AccountType.STUDENT;
    api.completedAt = '2026-12-07T10:00:00Z';
    api.search = `intent=join&token=${token}`;

    const markup = render(createElement(SetupPage), { token, error: new ApiError('GONE', 410) });

    expect(markup).toContain(pl.Setup.done.title);
    expect(markup).not.toContain('id="setup-invite-code"');
  });

  it('emits setup.join_completed with the written persona and no token', async () => {
    render(createElement(Probe));

    await captured?.submitJoin('SECRET-JOIN-TOKEN');

    const events = emittedEvents().filter((body) => body.event === 'setup.join_completed');
    expect(events).toEqual([{ event: 'setup.join_completed', persona: 'educator' }]);
    expect(JSON.stringify(emittedEvents())).not.toContain('SECRET-JOIN-TOKEN');
  });

  it('emits setup.create_completed with the written persona', async () => {
    render(createElement(Probe));

    await captured?.submitCreate('Klasa 2B');

    const events = emittedEvents().filter((body) => body.event === 'setup.create_completed');
    expect(events).toEqual([{ event: 'setup.create_completed', persona: 'educator' }]);
  });

  it('emits neither join nor create completion on a skip', async () => {
    render(createElement(Probe));

    await captured?.skip();

    expect(emittedEvents().filter((body) => body.event === 'setup.join_completed')).toHaveLength(0);
    expect(emittedEvents().filter((body) => body.event === 'setup.create_completed')).toHaveLength(
      0,
    );
  });

  it('emits neither join nor create failure on a failed skip', async () => {
    api.post.mockImplementation((url: string) =>
      url === '/api/v1/setup/finalize'
        ? Promise.reject(new ApiError('INTERNAL_SERVER', 500))
        : Promise.resolve({}),
    );
    render(createElement(Probe));

    await captured?.skip();

    const failures = emittedEvents().filter(
      (body) => body.event === 'setup.join_failed' || body.event === 'setup.create_failed',
    );
    expect(failures).toHaveLength(0);
  });

  it('emits setup.join_failed once with a bounded reason and no token', async () => {
    api.post.mockImplementation((url: string) =>
      url === '/api/v1/setup/finalize'
        ? Promise.reject(new ApiError('GONE', 410))
        : Promise.resolve({}),
    );
    render(createElement(Probe));

    await captured?.submitJoin('SECRET-JOIN-TOKEN');

    const events = emittedEvents().filter((body) => body.event === 'setup.join_failed');
    expect(events).toEqual([{ event: 'setup.join_failed', reason: 'expired-code' }]);
    expect(emittedEvents().filter((body) => body.event === 'setup.join_completed')).toHaveLength(0);
    expect(JSON.stringify(emittedEvents())).not.toContain('SECRET-JOIN-TOKEN');
  });

  it('emits setup.create_failed with the network reason on a transport failure', async () => {
    api.post.mockImplementation((url: string) =>
      url === '/api/v1/setup/finalize'
        ? Promise.reject(new ApiError('NETWORK_ERROR', 0))
        : Promise.resolve({}),
    );
    render(createElement(Probe));

    await captured?.submitCreate('Klasa 2B');

    const events = emittedEvents().filter((body) => body.event === 'setup.create_failed');
    expect(events).toEqual([{ event: 'setup.create_failed', reason: 'network' }]);
    expect(emittedEvents().filter((body) => body.event === 'setup.create_completed')).toHaveLength(
      0,
    );
  });
});

describe('the sign-up intent hint (#1192)', () => {
  it('marks the type step from /setup/state only with university-plan', () => {
    api.auth.user = { app_metadata: {} };
    api.claim = null;
    api.row = null;
    api.signupIntent = 'university-plan';
    expect(capturedState()).toMatchObject({ step: 'type', preselect: 'institution' });

    api.signupIntent = null;
    expect(capturedState()).toMatchObject({ step: 'type' });
    expect(capturedState()).not.toHaveProperty('preselect');
  });

  it('keeps the type step unmarked for any other intent', () => {
    api.auth.user = { app_metadata: {} };
    api.claim = null;
    api.row = null;
    for (const intent of [
      'start-learning',
      'start-quiz',
      'free-plan',
      'premium-plan',
      'plan:plus',
    ]) {
      api.signupIntent = intent;
      expect(capturedState()).toMatchObject({ step: 'type' });
      expect(capturedState()).not.toHaveProperty('preselect');
    }
  });
});

function capturedState() {
  render(createElement(Probe));
  if (!captured) throw new Error('the hook did not render');
  return captured.state;
}

describe('the session-refresh state', () => {
  it('paints the repair copy instead of the type or action step', () => {
    api.claim = null;
    api.row = AccountType.EDUCATOR;

    const markup = render(createElement(SetupPage));

    expect(markup).toContain('Sesja jest starsza niż Twoje konto.');
    expect(markup).toContain('Odśwież sesję');
    expect(markup).not.toContain('Wybierz, jak korzystasz ze StudiQ.');
    expect(markup).not.toContain('Przygotuj swoją przestrzeń.');
    expect(markup).not.toContain('Gotowe. Miłej pracy.');
    expect(countOutputs(markup)).toBe(1);
    // Sign-out stays reachable: the rail's control and the block's own.
    expect(markup.split('Wyloguj się').length - 1).toBeGreaterThanOrEqual(2);
  });

  it('calls the session-only refresh route from its control, then re-reads', async () => {
    api.claim = null;
    api.row = AccountType.EDUCATOR;
    render(createElement(Probe));
    const client = lastClient();
    const reset = vi.spyOn(client, 'resetQueries');
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    // The untyped phase cached a 401 on the org list; the refresh must clear it.
    await expect(
      client.fetchQuery({
        queryKey: ['orgs'],
        queryFn: () => Promise.reject(new Error('401')),
      }),
    ).rejects.toThrow('401');
    expect(client.getQueryState(['orgs'])?.status).toBe('error');

    expect(captured?.state.step).toBe('refresh');

    await captured?.refreshClaim();

    expect(api.post).toHaveBeenCalledWith('/api/v1/setup/session/refresh', {});
    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledWith({ queryKey: ['orgs'] });
    expect(client.getQueryState(['orgs'])?.status).not.toBe('error');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['setup-state'] });
  });

  it('does not re-read the claim or the setup state when the refresh fails', async () => {
    api.claim = null;
    api.row = AccountType.EDUCATOR;
    render(createElement(Probe));
    const client = lastClient();
    const reset = vi.spyOn(client, 'resetQueries');
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    await expect(
      client.fetchQuery({
        queryKey: ['orgs'],
        queryFn: () => Promise.reject(new Error('401')),
      }),
    ).rejects.toThrow('401');
    api.post.mockImplementation((url: string) =>
      url === '/api/v1/setup/session/refresh'
        ? Promise.reject(new Error('503'))
        : Promise.resolve({}),
    );

    await captured?.refreshClaim();

    expect(captured?.state.step).toBe('refresh');
    expect(api.refresh).not.toHaveBeenCalled();
    expect(reset).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(client.getQueryState(['orgs'])?.status).toBe('error');
  });

  it('states the failed refresh on the repair state', () => {
    const markup = render(
      createElement(SetupRefresh, {
        isRefreshing: false,
        failed: true,
        onRefresh: vi.fn(),
        onSignOut: vi.fn(),
      }),
    );

    expect(markup).toContain(pl.Setup.refresh.error);
  });
});
