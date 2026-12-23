import { AccountType } from '@studiq/authz';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ScopeGate } from '@/components/layout/scope-gate';
import { AuthProvider, useAuth } from '@/components/providers/AuthProvider';
import { OrgsProvider } from '@/components/providers/OrgsProvider';
import { QueryProvider } from '@/components/providers/QueryProvider';
import { useOrgs } from '@/hooks/use-orgs';
import { useAccountProfileName } from '@/hooks/use-account-name';
import type { OrgsPayload } from '@/lib/orgs';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const ORG_ID = '00000000-0000-4000-8000-000000000001';
const AUTH = {
  user: {
    id: 'user-1',
    aud: 'authenticated',
    role: 'authenticated',
    email: 'student@example.com',
    phone: '',
    app_metadata: { account_type: 'student' },
    user_metadata: {},
    created_at: '2026-01-01T00:00:00.000Z',
    is_anonymous: false,
  },
  session: {
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: 1_800_000_000,
    user: {
      id: 'user-1',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'student@example.com',
      phone: '',
      app_metadata: { account_type: 'student' },
      user_metadata: {},
      created_at: '2026-01-01T00:00:00.000Z',
      is_anonymous: false,
    },
  },
  claimedAccountType: AccountType.STUDENT,
};
const ORGS: OrgsPayload = {
  activeScope: 'org',
  orgs: [
    {
      id: ORG_ID,
      name: 'Classroom',
      orgRoleName: 'teacher',
      orgRoleId: 'role-1',
      isActive: true,
      canBill: false,
      logo_url: null,
      brand_color: null,
      brand_background_color: null,
      brand_accent_color: null,
      brand_scheme: 'user',
    },
  ],
};

function Probe() {
  const { user, isLoading, claimedAccountType } = useAuth();
  const { orgs, activeScope, isPending } = useOrgs();
  return createElement(
    'output',
    null,
    `${user?.id ?? 'none'}|${String(isLoading)}|${claimedAccountType ?? 'none'}|${orgs.length}|${activeScope}|${String(isPending)}`,
  );
}

function ProfileProbe() {
  return createElement('output', null, useAccountProfileName() ?? 'missing');
}

function render(ui: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(ui);
}

describe('server-seeded shell state', () => {
  it('starts AuthProvider from the verified initial state and skips the loading state', () => {
    const html = render(
      createElement(
        QueryProvider,
        null,
        createElement(
          AuthProvider,
          { initialAuth: AUTH },
          createElement(OrgsProvider, null, createElement(Probe)),
        ),
      ),
    );

    expect(html).toContain(`<output>user-1|false|student|0|unset|true</output>`);
  });

  it('keeps the loading state when no initial auth is supplied', () => {
    const html = render(
      createElement(
        QueryProvider,
        null,
        createElement(AuthProvider, {}, createElement(OrgsProvider, null, createElement(Probe))),
      ),
    );

    expect(html).toContain('<output>none|true|none|0|unset|true</output>');
  });

  it('settles ScopeGate synchronously with the seeded org payload', () => {
    const html = render(
      createElement(
        QueryProvider,
        { initialOrgs: ORGS },
        createElement(
          AuthProvider,
          { initialAuth: AUTH },
          createElement(
            OrgsProvider,
            null,
            createElement(ScopeGate, null, createElement('p', null, 'page body')),
          ),
        ),
      ),
    );

    expect(html).toContain('page body');
    expect(html).not.toContain('data-slot="scope-gate-pending"');
  });

  it('seeds the org query under the API payload shape', () => {
    const html = render(
      createElement(
        QueryProvider,
        { initialOrgs: ORGS },
        createElement(
          AuthProvider,
          { initialAuth: AUTH },
          createElement(OrgsProvider, null, createElement(Probe)),
        ),
      ),
    );

    expect(html).toContain(`<output>user-1|false|student|1|org|false</output>`);
  });

  it('seeds the profile name query from the server bootstrap', () => {
    const html = render(
      createElement(
        QueryProvider,
        { initialProfile: { fullName: 'Anne Teacher' } },
        createElement(AuthProvider, { initialAuth: AUTH }, createElement(ProfileProbe)),
      ),
    );

    expect(html).toContain('<output>Anne Teacher</output>');
  });

  it('refuses a consumer outside the provider', () => {
    expect(() =>
      render(
        createElement(
          QueryProvider,
          null,
          createElement(AuthProvider, { initialAuth: AUTH }, createElement(Probe)),
        ),
      ),
    ).toThrow('useOrgs must be used within an OrgsProvider');
  });
});
