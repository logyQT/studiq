import { AccountType } from '@studiq/authz';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SetupPage from '@/app/(frontend)/(setup)/setup/page';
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
  orgs: { isError: false },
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
    isLoading: api.auth.isLoading,
    refresh: vi.fn().mockResolvedValue(undefined),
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
  useSearchParams: () => new URLSearchParams(),
}));

let captured: ReturnType<typeof useSetupFlow> | null = null;

function Probe() {
  captured = useSetupFlow();
  return null;
}

function render(ui: ReturnType<typeof createElement>): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(['setup-state'], { accountType: 'educator', setupCompletedAt: null });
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
  api.orgs.isError = false;
  captured = null;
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
    render(createElement(Probe));

    captured?.selectPersona(AccountType.STUDENT);

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith('/api/v1/setup/events', {
      event: 'setup.persona_selected',
      persona: AccountType.STUDENT,
    });
    expect(captured?.claim).toBeNull();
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
