/**
 * Guard for #2048 slice 1: the sidebar links must not let Next prefetch every
 * nav route's RSC payload on mount, because each prefetch runs the app layout
 * and its database read. The pointer/focus intent prefetch stays.
 */

import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BookOpen, LayoutDashboard } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { NavMain } from '@/components/nav-main';
import type { NavItem } from '@/lib/nav-manifest';

const h = vi.hoisted(() => ({
  prefetch: vi.fn(),
  links: [] as Array<{
    href: string;
    prefetch?: boolean;
    onMouseEnter?: () => void;
    onFocus?: () => void;
    [key: string]: unknown;
  }>,
  buttons: [] as Array<Record<string, unknown>>,
}));

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

vi.mock('next/link', async () => {
  const react = await vi.importActual<typeof React>('react');
  return {
    default: function MockLink(
      props: {
        href: string;
        prefetch?: boolean;
        children?: React.ReactNode;
      } & Record<string, unknown>,
    ) {
      h.links.push(props);
      return react.createElement(
        'a',
        { href: props.href, 'data-nav-id': props['data-nav-id'] },
        props.children,
      );
    },
  };
});

vi.mock('@/hooks/use-nav-prefetch', () => ({
  useNavPrefetch: () => h.prefetch,
}));

vi.mock('@studiq/ui', async () => {
  const react = await vi.importActual<typeof React>('react');
  const wrap = (tag: string) =>
    function Wrap({ children }: { children?: React.ReactNode }) {
      return react.createElement(tag, null, children);
    };
  return {
    SidebarGroup: wrap('section'),
    SidebarGroupLabel: wrap('h2'),
    SidebarMenu: wrap('ul'),
    SidebarMenuButton: function Button({
      children,
      ...props
    }: { children?: React.ReactNode } & Record<string, unknown>) {
      h.buttons.push(props);
      return react.createElement('div', null, children);
    },
    SidebarMenuItem: wrap('li'),
  };
});

const ITEMS: NavItem[] = [
  {
    id: 'app.overview',
    route: '/app',
    icon: LayoutDashboard,
    titleKey: 'app_overview',
    requires: {},
    defaultCategory: 'sidebar_main',
  },
  {
    id: 'app.quiz',
    route: '/app/study/quiz',
    icon: BookOpen,
    titleKey: 'app_quiz',
    requires: {},
    defaultCategory: 'sidebar_study',
    badge: 3,
  },
];

function render(activeId: NavItem['id'] | null): string {
  h.links.length = 0;
  h.buttons.length = 0;
  return renderToStaticMarkup(
    createElement(NavMain, { items: ITEMS, label: 'sidebar_study', activeId }),
  );
}

describe('NavMain', () => {
  it('turns off automatic RSC prefetch on every link', () => {
    render('app.overview');
    expect(h.links).toHaveLength(ITEMS.length);
    for (const link of h.links) {
      expect(link.prefetch).toBe(false);
    }
  });

  it('still warms the destination data on pointer enter and keyboard focus', () => {
    render(null);
    const quiz = h.links.find((link) => link.href === '/app/study/quiz');
    expect(quiz).toBeDefined();
    quiz?.onMouseEnter?.();
    quiz?.onFocus?.();
    expect(h.prefetch.mock.calls).toEqual([['/app/study/quiz'], ['/app/study/quiz']]);
  });

  it('keeps the active state, tooltip and badge', () => {
    const html = render('app.quiz');
    expect(h.buttons[0].isActive).toBe(false);
    expect(h.buttons[1].isActive).toBe(true);
    expect(h.buttons[1].tooltip).toBe('app_quiz');
    expect(html).toContain('data-nav-id="app.quiz"');
    expect(html).toContain('>3<');
  });
});
