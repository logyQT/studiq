/**
 * Guard for the floating phone menu (#1802).
 *
 * The radial speed dial burst three icon buttons out of a FAB and put them before
 * the trigger in the DOM, so Tab left the dial (#1718). The replacement is one
 * trigger that opens the kit menu. A phone menu has no DOM here, so the closed
 * trigger and the item list are read from the returned elements; the keyboard
 * walk itself is pinned in `__tests__/e2e/mobile-action-menu.spec.ts`.
 */

import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { Plus, Sparkles } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import type { ActionMenuItemProps } from '@/components/shared/action-menu/action-menu';
import {
  focusTrigger,
  type MobileAction,
  MobileActionItems,
  MobileActionMenu,
} from '@/components/shared/action-menu/mobile-action-menu';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { en, pl } as const;

const actions: MobileAction[] = [
  { icon: Plus, label: 'New flashcard', onClick: () => {} },
  { icon: Sparkles, label: 'Generate', onClick: () => {} },
];

function render(locale: 'en' | 'pl', items: MobileAction[]): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(MobileActionMenu, { actions: items }),
    ),
  );
}

function itemOf(node: ReactNode): ReactElement<ActionMenuItemProps> {
  if (!isValidElement<ActionMenuItemProps>(node)) throw new Error('not an item');
  return node;
}

/** The items the component returns, with its wrapper fragment unfolded. */
function itemsOf(list: MobileAction[]): Array<ReactElement<ActionMenuItemProps>> {
  const fragment = MobileActionItems({ actions: list });
  if (!isValidElement<{ children?: ReactNode }>(fragment)) throw new Error('not an element');
  return Children.toArray(fragment.props.children).map(itemOf);
}

describe('mobile action menu items', () => {
  it('renders one item per action, in the caller’s order, at the touch height', () => {
    const items = itemsOf(actions);

    expect(items).toHaveLength(actions.length);
    for (const [index, item] of items.entries()) {
      expect(item.props.icon).toBe(actions[index]?.icon);
      expect(item.props.children).toBe(actions[index]?.label);
      expect(item.props.className).toBe('min-h-11');
    }
  });

  it('runs only the action that was selected', () => {
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    const [firstItem] = itemsOf([
      { icon: Plus, label: 'New flashcard', onClick: first },
      { icon: Sparkles, label: 'Generate', onClick: second },
    ]);

    firstItem?.props.onSelect();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('mobile action menu trigger', () => {
  it('renders one 44px trigger and no action before the menu opens', () => {
    const markup = render('en', actions);
    const buttons = [...markup.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag);

    expect(buttons).toHaveLength(1);
    expect(buttons[0] ?? '').toContain('size-11');
    expect(buttons[0] ?? '').toContain('rounded-md');
    expect(markup).not.toContain('role="menuitem"');
  });

  it('names the trigger in the page language', () => {
    expect(render('en', actions)).toContain(en.A11y.mobile_actions);
    expect(render('pl', actions)).toContain(pl.A11y.mobile_actions);
  });

  it('leaves the corner to the caller instead of floating at the bottom', () => {
    expect(render('en', actions)).not.toContain('fixed');
  });

  it('renders no trigger when the caller has no action', () => {
    expect(render('en', [])).toBe('');
  });
});

describe('mobile action menu focus return', () => {
  it('returns the focus to the trigger on close', () => {
    const focus = vi.fn();

    focusTrigger({ focus });

    expect(focus).toHaveBeenCalledTimes(1);
  });

  it('survives a close before the trigger is mounted', () => {
    expect(() => focusTrigger(null)).not.toThrow();
  });
});
