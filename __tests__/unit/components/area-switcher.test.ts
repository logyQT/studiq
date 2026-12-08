import { Permission } from '@studiq/authz';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarProvider } from '@studiq/ui';
import { AreaSwitcher } from '@/components/layout/area-switcher';
import type { DashboardArea, PermissionMap } from '@/lib/dashboard-home';

const state = vi.hoisted(() => ({
  data: undefined as { permissions: PermissionMap } | undefined,
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock('next/link', async () => {
  const { createElement: h } = await import('react');
  return {
    default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
      h('a', { href, ...rest }, children),
  };
});

vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ data: state.data }),
}));

vi.mock('@/hooks/use-nav-prefetch', () => ({
  useNavPrefetch: () => () => {},
}));

function render(currentArea: DashboardArea): string {
  return renderToStaticMarkup(
    createElement(SidebarProvider, null, createElement(AreaSwitcher, { currentArea })),
  );
}

function renderedLinks(html: string): string[] {
  return [...html.matchAll(/data-area-link="([^"]*)"/g)].map((match) => match[1]);
}

const dual: PermissionMap = {
  [Permission.ORG_MEMBER_MANAGE]: 'organization',
  [Permission.GROUP_MANAGE]: 'group',
};

describe('AreaSwitcher', () => {
  beforeEach(() => {
    state.data = { permissions: dual };
  });

  it('renders one link per offerable area, never the current one', () => {
    expect(renderedLinks(render('/manage'))).toEqual(['/edu', '/app']);
    expect(renderedLinks(render('/edu'))).toEqual(['/manage', '/app']);
    expect(renderedLinks(render('/app'))).toEqual(['/manage', '/edu']);
  });

  it('labels each link from the DashboardLayout messages', () => {
    const html = render('/manage');
    expect(html).toContain('area_edu');
    expect(html).toContain('student_dashboard');
  });

  it('renders nothing for a caller with no other area to reach', () => {
    state.data = undefined;
    const html = render('/app');
    expect(renderedLinks(html)).toEqual([]);
    expect(html).not.toContain('data-area-link');
  });

  it('keeps /app reachable from an area when the permission map has not resolved', () => {
    state.data = undefined;
    expect(renderedLinks(render('/manage'))).toEqual(['/app']);
  });
});
