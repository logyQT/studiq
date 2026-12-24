import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { CollectionTitleMenu } from '@/components/shared/collection-title-menu';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { en, pl } as const;

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container =
    (tag: string, slot: string) =>
    ({ children }: { children?: React.ReactNode }) =>
      react.createElement(tag, { 'data-slot': slot }, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('div', 'dropdown-menu'),
    DropdownMenuTrigger: container('div', 'dropdown-menu-trigger'),
    DropdownMenuContent: container('div', 'dropdown-menu-content'),
    DropdownMenuItem: function MockItem({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item' }, children);
    },
    Tooltip: container('div', 'tooltip'),
    TooltipTrigger: container('div', 'tooltip-trigger'),
    TooltipContent: container('div', 'tooltip-content'),
  };
});

function render(
  locale: 'en' | 'pl',
  onImport?: () => void,
  title = 'Talie fiszek',
  className?: string,
): string {
  const t = createTranslator({
    locale,
    messages: messages[locale],
    namespace: 'Common',
  });
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(CollectionTitleMenu, { title, t, onImport, className }),
    ),
  );
}

describe('CollectionTitleMenu', () => {
  it('names the trigger as collection actions in both languages', () => {
    expect(render('en', undefined, 'Decks')).toContain('Collection actions: Decks');
    expect(render('pl')).toContain('Akcje kolekcji: Talie fiszek');
  });

  it('offers Import only when onImport is available', () => {
    expect(render('en')).not.toContain('>Import<');
    expect(render('en', () => {})).toContain('>Import<');
    expect(render('pl', () => {})).toContain('>Importuj<');
  });

  it('accepts trigger classes for the toolbar placement', () => {
    expect(render('en', undefined, 'Decks', 'toolbar-trigger')).toContain('toolbar-trigger');
  });

  it('matches the toolbar control surface in toolbar placement', () => {
    const t = createTranslator({ locale: 'en', messages: en, namespace: 'Common' });
    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        createElement(CollectionTitleMenu, { title: 'Decks', t, placement: 'toolbar' }),
      ),
    );

    expect(markup).toContain('border-input');
    expect(markup).toContain('bg-card');
  });
});
