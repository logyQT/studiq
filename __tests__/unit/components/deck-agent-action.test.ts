/**
 * Guard for "Create with Agent" in the deck header menu (#1802 correction).
 *
 * Below `sm` the deck header menu carries the generator, because the toolbar
 * button that owns it on desktop is not the phone's first reach. At `sm` and up
 * the toolbar already shows it, so the menu entry must not duplicate it.
 *
 * The dropdown content is portaled and only mounted while open, so a static
 * render cannot reach the real primitive. The menu parts become plain wrappers
 * here, the same approach `action-menu.render.test.ts` uses.
 */

import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement, Fragment, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { Eye, FileUp } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { deckAgentAction } from '@/components/flashcards/shared/deck-agent-action';
import { ActionMenu, ActionMenuItem } from '@/components/shared/action-menu/action-menu';
import en from '@/i18n/messages/en.json';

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
    DropdownMenuItem: function MockItem({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item' }, children);
    },
  };
});

interface Gate {
  canGenerate: boolean;
  canUpdateDeck: boolean;
  canCreateCard: boolean;
  isPhone: boolean | null;
}

/**
 * The header menu as the deck screen composes it: Import and the agent entry in
 * the `actions` slot, then Suspend in `secondary`. The fragment wrapper matters
 * — it is what the kit has to count through.
 */
function renderHeaderMenu(gate: Gate): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(ActionMenu, {
        t: createTranslator({ locale: 'en', messages: en, namespace: 'Common' }),
        srLabel: { k: 'more_actions_deck' },
        actions: createElement(
          Fragment,
          null,
          gate.canUpdateDeck &&
            createElement(ActionMenuItem, { icon: FileUp, onSelect: () => {} }, 'Import'),
          deckAgentAction({
            ...gate,
            label: 'Create with Agent',
            onSelect: () => {},
          }),
        ),
        secondary: createElement(ActionMenuItem, { icon: Eye, onSelect: () => {} }, 'Suspend'),
      }),
    ),
  );
}

const separators = (markup: string) => markup.match(/<hr/g) ?? [];

const entitled = { canGenerate: true, canUpdateDeck: true, canCreateCard: true };

describe('deck header agent entry', () => {
  it('sits in the menu on the phone', () => {
    const markup = renderHeaderMenu({ ...entitled, isPhone: true });

    expect(markup).toContain('Create with Agent');
    // It is a menu item, not a toolbar button beside the trigger.
    expect(markup.indexOf('Create with Agent')).toBeGreaterThan(
      markup.indexOf('dropdown-menu-content'),
    );
  });

  it('is hidden at sm and up, where the toolbar button shows', () => {
    expect(renderHeaderMenu({ ...entitled, isPhone: false })).not.toContain('Create with Agent');
  });

  it('is hidden while the viewport is still unknown', () => {
    expect(renderHeaderMenu({ ...entitled, isPhone: null })).not.toContain('Create with Agent');
  });

  it('is hidden without the ai.chat entitlement', () => {
    expect(renderHeaderMenu({ ...entitled, canGenerate: false, isPhone: true })).not.toContain(
      'Create with Agent',
    );
  });

  it('is hidden without the deck update permission', () => {
    expect(renderHeaderMenu({ ...entitled, canUpdateDeck: false, isPhone: true })).not.toContain(
      'Create with Agent',
    );
  });

  it('is hidden without the flashcard create permission, as on the toolbar', () => {
    expect(renderHeaderMenu({ ...entitled, canCreateCard: false, isPhone: true })).not.toContain(
      'Create with Agent',
    );
  });

  it('renders no empty action group or separator for a viewer who cannot edit', () => {
    const markup = renderHeaderMenu({ ...entitled, canUpdateDeck: false, isPhone: true });

    // Nothing of the owner's group survives: no items, and no separator above
    // Suspend where the empty group would sit.
    expect(markup).not.toContain('Import');
    expect(markup).not.toContain('Create with Agent');
    expect(separators(markup)).toHaveLength(0);
    expect(markup.indexOf('dropdown-menu-content')).toBeLessThan(markup.indexOf('Suspend'));
  });

  it('keeps one separator between the owner’s group and the state actions', () => {
    const markup = renderHeaderMenu({ ...entitled, isPhone: true });

    expect(separators(markup)).toHaveLength(1);
    expect(markup.indexOf('<hr')).toBeGreaterThan(markup.indexOf('Create with Agent'));
    expect(markup.indexOf('<hr')).toBeLessThan(markup.indexOf('Suspend'));
  });

  it('routes to the generator through the same handler the toolbar passes', () => {
    const onSelect = vi.fn<() => void>();
    const item = deckAgentAction({ ...entitled, isPhone: true, label: 'x', onSelect });
    if (!isValidElement<{ onSelect: () => void }>(item)) {
      throw new Error('the entry renders no item');
    }

    item.props.onSelect();

    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
