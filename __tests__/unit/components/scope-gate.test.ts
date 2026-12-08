import type { ActiveScope } from '@studiq/authz';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScopeGate } from '@/components/layout/scope-gate';

const state = vi.hoisted(() => {
  const initial: {
    orgs: Array<{ id: string; isActive: boolean }>;
    activeOrg: { id: string; isActive: boolean } | null;
    activeScope: ActiveScope;
    isPending: boolean;
    isError: boolean;
    hasOrgsData: boolean;
    autoSelectError: boolean;
    refetch: () => void;
    retryAutoSelect: () => void;
  } = {
    orgs: [],
    activeOrg: null,
    activeScope: 'unset',
    isPending: false,
    isError: false,
    hasOrgsData: true,
    autoSelectError: false,
    refetch: () => {},
    retryAutoSelect: () => {},
  };
  return initial;
});

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => state,
}));

function render(): string {
  return renderToStaticMarkup(
    createElement(ScopeGate, null, createElement('p', null, 'page body')),
  );
}

describe('ScopeGate', () => {
  beforeEach(() => {
    state.orgs = [{ id: 'org-1', isActive: true }];
    state.activeOrg = { id: 'org-1', isActive: true };
    state.activeScope = 'org';
    state.isPending = false;
    state.isError = false;
    state.hasOrgsData = true;
    state.autoSelectError = false;
  });

  it('renders a busy skeleton while the membership list loads', () => {
    state.isPending = true;
    state.orgs = [];
    state.activeOrg = null;
    const html = render();

    expect(html).toContain('data-slot="scope-gate-pending"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toContain('page body');
  });

  it('renders the children once the scope is settled', () => {
    const html = render();

    expect(html).toContain('page body');
    expect(html).not.toContain('data-slot="scope-gate');
  });

  it('renders the children for a chosen personal scope', () => {
    state.activeOrg = null;
    state.activeScope = 'personal';
    const html = render();

    expect(html).toContain('page body');
  });

  it('renders a retry card when the membership list failed', () => {
    state.isError = true;
    state.hasOrgsData = false;
    const html = render();

    expect(html).toContain('data-slot="scope-gate-error"');
    expect(html).toContain('load_error');
    expect(html).toContain('retry');
    expect(html).not.toContain('page body');
  });

  it('keeps the page when a background refetch of the membership list failed', () => {
    // Cached memberships answer the scope question; a transient refetch failure
    // must not take the whole page down (M1).
    state.isError = true;
    const html = render();

    expect(html).toContain('page body');
    expect(html).not.toContain('data-slot="scope-gate');
  });

  it('renders a retry card when the first-org selection failed', () => {
    state.orgs = [{ id: 'org-1', isActive: false }];
    state.activeOrg = null;
    state.activeScope = 'unset';
    state.autoSelectError = true;
    const html = render();

    expect(html).toContain('data-slot="scope-gate-error"');
    expect(html).not.toContain('page body');
  });
});
