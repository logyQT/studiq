/**
 * Render guard for the action-menu kit's one visual shape (#1771).
 *
 * The dropdown content is portaled and only mounted while open, so a static
 * render cannot reach the real primitive. The menu parts become plain wrappers
 * here — the same approach the dialog label tests use — so the rendered order,
 * the destructive item and every icon are visible in the markup. The kit's
 * behaviour is pinned in `action-menu.test.ts`.
 */

import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { Eye } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionMenu,
  ActionMenuItem,
  type ActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (tag: string, slot: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement(tag, { 'data-slot': slot }, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('div', 'dropdown-menu'),
    DropdownMenuTrigger: container('div', 'dropdown-menu-trigger'),
    DropdownMenuContent: container('div', 'dropdown-menu-content'),
    DropdownMenuSeparator: () =>
      react.createElement('hr', { 'data-slot': 'dropdown-menu-separator' }),
    DropdownMenuItem: function MockItem({
      children,
      variant,
    }: {
      children?: React.ReactNode;
      variant?: string;
    }) {
      return react.createElement(
        'div',
        { 'data-slot': 'dropdown-menu-item', 'data-variant': variant },
        children,
      );
    },
    DropdownMenuSub: container('div', 'dropdown-menu-sub'),
    DropdownMenuSubTrigger: container('div', 'dropdown-menu-sub-trigger'),
    DropdownMenuSubContent: container('div', 'dropdown-menu-sub-content'),
  };
});

const menu: ActionMenuProps = {
  srLabel: { k: 'more_actions_for', values: { name: 'Deck' } },
  select: { label: 'Select Cards', onSelect: () => {} },
  edit: { label: 'Edit', onSelect: () => {} },
  secondary: createElement(ActionMenuItem, { icon: Eye, onSelect: () => {} }, 'Suspend'),
  deleteAction: { label: 'Delete', onSelect: () => {} },
};

function render(locale: 'en' | 'pl', props: ActionMenuProps): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: locale === 'en' ? en : pl, timeZone: 'UTC' },
      createElement(ActionMenu, props),
    ),
  );
}

const iconClasses = (markup: string) =>
  [...markup.matchAll(/class="(lucide [^"]*)"/g)].map(([, classes = '']) => classes);

describe('action menu render', () => {
  it('renders one destructive Trash2 delete, last and behind a separator', () => {
    const markup = render('en', menu);

    expect(markup.match(/data-variant="destructive"/g) ?? []).toHaveLength(1);
    expect(markup.indexOf('lucide-trash-2')).toBeGreaterThan(markup.lastIndexOf('<hr'));
    expect(markup.slice(markup.lastIndexOf('<hr'))).not.toContain('Edit');
  });

  it('renders the groups in the fixed order', () => {
    const markup = render('en', menu);

    for (const label of ['Select Cards', 'Edit', 'Suspend', 'Delete']) {
      expect(markup.indexOf(label)).toBeGreaterThanOrEqual(0);
    }
    expect(markup.indexOf('Select Cards')).toBeLessThan(markup.indexOf('Edit'));
    expect(markup.indexOf('Edit')).toBeLessThan(markup.indexOf('Suspend'));
    expect(markup.indexOf('Suspend')).toBeLessThan(markup.indexOf('Delete'));
  });

  it('renders every icon at size-4 with no hand-tuned gap', () => {
    const classes = iconClasses(render('en', menu));

    expect(classes.length).toBeGreaterThan(0);
    for (const icon of classes) expect(icon).toContain('size-4');
    for (const icon of classes) expect(icon).not.toMatch(/\b(h-3|h-4|mr-2)\b/);
  });

  it('names the trigger in the page language', () => {
    expect(render('en', menu)).toContain('More actions: Deck');
    expect(render('pl', menu)).toContain('Więcej akcji: Deck');
  });
});
