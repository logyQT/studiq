import { AccountType } from '@studiq/authz';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SetupPage from '@/app/(frontend)/(setup)/setup/page';
import { SetupRefresh } from '@/components/setup/setup-refresh';
import { useSetupFlow } from '@/hooks/use-setup-flow';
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
  orgs: { isError: false },
  // The URL the shell arrives with, e.g. `intent=join` from the org switcher.
  search: '',
  // The session re-read the refresh control must trigger: a repaired cookie is
  // only an advance if the shell asks `/auth/me` again.
  refresh: vi.fn<() => Promise<void>>(),
}));

function isEvent(body: unknown, event: string): boolean {
  return typeof body === 'object' && body !== null && 'event' in body && body.event === event;
}

vi.mock('@/lib/api', () => ({
  apiGet: api.get,
  apiPost: api.post,
}));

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
    isPending: false,
    isFetching: false,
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

function render(ui: ReturnType<typeof createElement>): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(['setup-state'], { accountType: api.row, setupCompletedAt: null });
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
});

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
