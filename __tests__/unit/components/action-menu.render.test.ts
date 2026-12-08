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
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { ArrowDownToLine, Eye } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionMenu,
  ActionMenuItem,
  actionMenuTrigger,
  type ActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { en, pl } as const;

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
      className,
    }: {
      children?: React.ReactNode;
      variant?: string;
      className?: string;
    }) {
      return react.createElement(
        'div',
        { 'data-slot': 'dropdown-menu-item', 'data-variant': variant, className },
        children,
      );
    },
    DropdownMenuSub: container('div', 'dropdown-menu-sub'),
    DropdownMenuSubTrigger: container('div', 'dropdown-menu-sub-trigger'),
    DropdownMenuSubContent: container('div', 'dropdown-menu-sub-content'),
  };
});

function menuFor(locale: 'en' | 'pl', open?: ActionMenuProps['open']): ActionMenuProps {
  return {
    t: createTranslator({ locale, messages: messages[locale], namespace: 'Common' }),
    srLabel: { k: 'more_actions_for', values: { name: 'Deck' } },
    select: { label: 'Select Cards', onSelect: () => {} },
    edit: { label: 'Edit', onSelect: () => {} },
    open,
    secondary: createElement(ActionMenuItem, { icon: Eye, onSelect: () => {} }, 'Suspend'),
    deleteAction: { label: 'Delete', onSelect: () => {} },
  };
}

function render(locale: 'en' | 'pl', props: ActionMenuProps): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(ActionMenu, props),
    ),
  );
}

const iconClasses = (markup: string) =>
  [...markup.matchAll(/class="(lucide [^"]*)"/g)].map(([, classes = '']) => classes);

/** The item that carries `label`, from its own opening tag up to the label. */
const itemBefore = (markup: string, label: string) =>
  markup.slice(
    markup.lastIndexOf('data-slot="dropdown-menu-item"', markup.indexOf(label)),
    markup.indexOf(label),
  );

/** Every item's opening tag, so an item's own classes can be read. */
const itemTags = (markup: string) =>
  markup.match(/<div[^>]*data-slot="dropdown-menu-item"[^>]*>/g) ?? [];

describe('action menu render', () => {
  it('renders one destructive Trash2 delete, last and behind a separator', () => {
    const markup = render('en', menuFor('en'));

    expect(markup.match(/data-variant="destructive"/g) ?? []).toHaveLength(1);
    expect(markup.indexOf('lucide-trash-2')).toBeGreaterThan(markup.lastIndexOf('<hr'));
    expect(markup.slice(markup.lastIndexOf('<hr'))).not.toContain('Edit');
  });

  it('renders the groups in the fixed order', () => {
    const markup = render('en', menuFor('en'));

    for (const label of ['Select Cards', 'Edit', 'Suspend', 'Delete']) {
      expect(markup.indexOf(label)).toBeGreaterThanOrEqual(0);
    }
    expect(markup.indexOf('Select Cards')).toBeLessThan(markup.indexOf('Edit'));
    expect(markup.indexOf('Edit')).toBeLessThan(markup.indexOf('Suspend'));
    expect(markup.indexOf('Suspend')).toBeLessThan(markup.indexOf('Delete'));
  });

  it('renders no separator for a group its slot leaves empty', () => {
    const markup = render('en', {
      ...menuFor('en'),
      select: undefined,
      edit: undefined,
      open: undefined,
      actions: createElement(Fragment, null),
    });

    // Two groups remain (state actions, delete): one separator, and none above
    // the first item where the empty group would sit.
    expect(markup.match(/<hr/g) ?? []).toHaveLength(1);
    expect(markup.indexOf('Suspend')).toBeLessThan(markup.indexOf('<hr'));
  });

  it('renders no group for an empty fragment in the state slot', () => {
    const markup = render('en', {
      ...menuFor('en'),
      select: undefined,
      secondary: createElement(Fragment, null),
    });

    // Two groups remain — the actions and delete — so one separator; the empty
    // fragment is not a group of its own.
    expect(markup.match(/<hr/g) ?? []).toHaveLength(1);
    expect(markup.indexOf('<hr')).toBeGreaterThan(markup.indexOf('Edit'));
    expect(markup.indexOf('<hr')).toBeLessThan(markup.indexOf('Delete'));
  });

  it('renders every icon at size-4 with no hand-tuned gap', () => {
    const classes = iconClasses(render('en', menuFor('en')));

    expect(classes.length).toBeGreaterThan(0);
    for (const icon of classes) expect(icon).toContain('size-4');
    for (const icon of classes) expect(icon).not.toMatch(/\b(h-3|h-4|mr-2)\b/);
  });

  it('names the trigger in the page language', () => {
    expect(render('en', menuFor('en'))).toContain('More actions: Deck');
    expect(render('pl', menuFor('pl'))).toContain('Więcej akcji: Deck');
  });

  it('gives every item a 44 px floor in touch mode and leaves the desktop menu compact', () => {
    // `min-h-11` is 2.75rem: the 44 px touch target the stacked row promises.
    // A caller-provided slot is its own node, so it stays out of this check.
    const touchTags = itemTags(
      render('en', { ...menuFor('en'), touch: true, secondary: undefined }),
    );
    const desktopTags = itemTags(render('en', { ...menuFor('en'), secondary: undefined }));

    expect(touchTags.length).toBeGreaterThan(0);
    for (const tag of touchTags) expect(tag).toContain('min-h-11');
    for (const tag of desktopTags) expect(tag).not.toContain('min-h-');
  });

  it('renders the manage word and the arrow for the manage variant', () => {
    const markup = render('pl', menuFor('pl', { mode: 'manage', onSelect: () => {} }));
    const word = pl.Common.common_manage;

    expect(word.length).toBeGreaterThan(0);
    expect(markup).toContain(`>${word}<`);
    expect(itemBefore(markup, `>${word}<`)).toContain('lucide-arrow-right');
  });

  it('renders the caller’s word and the eye for the view variant', () => {
    const markup = render(
      'en',
      menuFor('en', { mode: 'view', label: 'View Bank', onSelect: () => {} }),
    );

    expect(markup).toContain('>View Bank<');
    expect(itemBefore(markup, '>View Bank<')).toContain('lucide-eye');
  });

  it('takes the manage word from the caller’s translator', () => {
    const overridden = createTranslator({
      locale: 'en',
      messages: { ...en, Common: { ...en.Common, common_manage: 'Open' } },
      namespace: 'Common',
    });
    const markup = render('en', {
      ...menuFor('en'),
      t: overridden,
      open: { mode: 'manage', onSelect: () => {} },
    });

    expect(markup).toContain('>Open<');
    expect(markup).not.toContain(`>${en.Common.common_manage}<`);
  });
});

describe('labelled action menu trigger', () => {
  it('renders the kit chrome with the caller’s words as its name', () => {
    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        actionMenuTrigger({ label: 'Transfer', icon: ArrowDownToLine }),
      ),
    );

    expect(markup).toContain('>Transfer<');
    expect(markup).toContain('lucide-arrow-down-to-line');
    expect(markup).toContain('text-muted-foreground');
    // The kit's 32 px form, not the default Button's 36 px box with its own `py-2` (#1803).
    expect(markup).toContain('gap-1.5');
    expect(markup).not.toContain('py-2');
    // The words name the trigger, so there is no second, screen-reader-only name.
    expect(markup).not.toContain('sr-only');
    expect(iconClasses(markup)).toEqual(['lucide lucide-arrow-down-to-line size-4']);
  });
});
