/**
 * The client half of the org switch palette (#2052): the hook stores the
 * snapshot the switch answers, and the provider paints it while the
 * entitlements of that organization are not there yet.
 *
 * The test environment has no DOM. `useLayoutEffect` runs during the static
 * render here, so the snapshot the provider reports can be read.
 */

import type { BrandingSnapshot } from '@studiq/palette';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBrandingData } from '@/components/providers/BrandingProvider';
import { OrgsProvider } from '@/components/providers/OrgsProvider';
import { useOrgs } from '@/hooks/use-orgs';
import { apiPost } from '@/lib/api';
import { brandingKeys } from '@/lib/query-keys';

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useLayoutEffect: (effect: () => void) => effect(),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/app',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'user-1', app_metadata: {} }, isLoading: false }),
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiPost: vi.fn(),
}));

const ORG = 'org-2';

const branding: BrandingSnapshot = {
  orgId: ORG,
  logoUrl: null,
  primaryColor: '#0b6e4f',
  backgroundColor: null,
  accentColor: null,
  scheme: 'light',
  palette: null,
};

const stored: BrandingSnapshot = { ...branding, primaryColor: '#b3261e' };

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient();
  queryClient.setQueryData(['orgs'], {
    activeScope: 'org',
    orgs: [{ id: ORG, name: 'Two', isActive: true }],
  });
  vi.mocked(apiPost).mockReset();
});

function render(element: React.ReactElement): void {
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(OrgsProvider, { children: element }),
    ),
  );
}

function painted(): BrandingSnapshot | null | undefined {
  const onSnapshot = vi.fn<(snapshot: BrandingSnapshot | null) => void>();
  render(createElement(AppBrandingData, { initial: stored, onSnapshot, onOrgId: vi.fn() }));
  return onSnapshot.mock.lastCall?.[0];
}

describe('branding while the entitlements are not there', () => {
  it('paints the snapshot of the switch', () => {
    queryClient.setQueryData(brandingKeys.switched(ORG), branding);

    expect(painted()).toEqual(branding);
  });

  it('paints nothing when the switch answered null', () => {
    queryClient.setQueryData(brandingKeys.switched(ORG), null);

    expect(painted()).toBeNull();
  });

  it('keeps the server snapshot without a switch', () => {
    expect(painted()).toEqual(stored);
  });
});

describe('useOrgs', () => {
  it('caches the branding the switch answers', async () => {
    vi.mocked(apiPost).mockResolvedValue({ scope: 'org', orgId: ORG, branding });
    const captured: { switchOrg?: (orgId: string) => void } = {};
    function Probe() {
      captured.switchOrg = useOrgs().switchOrg;
      return null;
    }
    render(createElement(Probe));

    captured.switchOrg?.(ORG);

    await vi.waitFor(() =>
      expect(queryClient.getQueryData(brandingKeys.switched(ORG))).toEqual(branding),
    );
  });
});
