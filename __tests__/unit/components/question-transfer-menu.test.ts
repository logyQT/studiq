/**
 * Guard for the question transfer menu (#1803).
 *
 * The menu keeps its label, its placement and its three items, but its trigger
 * now comes from the action-menu kit, so it matches the row menus beside it and
 * draws the kit's click boundary at the trigger and at the content. The content
 * is portaled and only mounted while open, so the menu parts are plain wrappers
 * here, as in the kit's render test, and the two boundaries record their handler.
 */

import type * as Ui from '@studiq/ui';
import { NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionBankTransfer } from '@/components/questions/shared/question-transfer';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { en, pl } as const;

type Boundary = (event: { stopPropagation: () => void }) => void;

const recorded = vi.hoisted(() => ({
  trigger: undefined as Boundary | undefined,
  content: undefined as Boundary | undefined,
  items: [] as string[],
}));

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (slot: string, capture?: 'trigger' | 'content') =>
    function MockPart({ children, onClick }: { children?: React.ReactNode; onClick?: Boundary }) {
      if (capture && onClick) recorded[capture] = onClick;
      return react.createElement('div', { 'data-slot': slot }, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('dropdown-menu'),
    DropdownMenuTrigger: container('dropdown-menu-trigger', 'trigger'),
    DropdownMenuContent: container('dropdown-menu-content', 'content'),
    DropdownMenuLabel: container('dropdown-menu-label'),
    DropdownMenuSeparator: () =>
      react.createElement('hr', { 'data-slot': 'dropdown-menu-separator' }),
    DropdownMenuItem: function MockItem({ children }: { children?: React.ReactNode }) {
      const parts = react.Children.toArray(children);
      const label = parts.filter((child) => typeof child === 'string').join('');
      recorded.items.push(label);
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item' }, children);
    },
  };
});

vi.mock('@/hooks/use-api', () => ({
  useApiMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

function render(
  locale: 'en' | 'pl',
  access: { canExport: boolean; canImport: boolean } = { canExport: true, canImport: true },
): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(QuestionBankTransfer, { bankId: 'bank-1', ...access }),
    ),
  );
}

/** The markup between the trigger's opening tag and the content's. */
function triggerMarkup(markup: string): string {
  return markup.slice(
    markup.indexOf('data-slot="dropdown-menu-trigger"'),
    markup.indexOf('data-slot="dropdown-menu-content"'),
  );
}

function boundaryOf(handler: Boundary | undefined): Boundary {
  if (!handler) throw new Error('the menu does not draw the kit boundary here');
  return handler;
}

/** Delivers one click the way React walks a portal: up the tree until one handler stops it. */
function clickThrough(handlers: Boundary[]): boolean {
  const event = {
    stopped: false,
    stopPropagation() {
      event.stopped = true;
    },
  };
  for (const handler of handlers) {
    if (event.stopped) break;
    handler(event);
  }
  return event.stopped;
}

beforeEach(() => {
  recorded.trigger = undefined;
  recorded.content = undefined;
  recorded.items.length = 0;
});

describe('question transfer trigger', () => {
  it('renders the kit’s labelled trigger with the menu’s own words', () => {
    const markup = render('en');
    const trigger = triggerMarkup(markup);

    expect(trigger).toContain('lucide-arrow-down-to-line');
    expect(trigger).toContain('size-4');
    // The kit's quiet chrome, so the trigger matches the row menus beside it.
    expect(trigger).toContain('text-muted-foreground');
    expect(trigger).not.toMatch(/mr-2|h-4 w-4/);
  });

  it.each(['en', 'pl'] as const)('keeps the label in %s', (locale) => {
    const trigger = triggerMarkup(render(locale)).replaceAll('&amp;', '&');
    expect(trigger).toContain(messages[locale].QuestionTransfer.menu_label);
  });
});

describe('question transfer permission', () => {
  it('renders the trigger and its three items for a caller who may export and import', () => {
    const markup = render('en', { canExport: true, canImport: true });

    expect(markup).toContain('data-slot="dropdown-menu-trigger"');
    expect(recorded.items).toEqual([
      en.QuestionTransfer.export_csv,
      en.QuestionTransfer.export_json,
      en.QuestionTransfer.import_action,
    ]);
  });

  it('offers only the export items to a caller without question.create', () => {
    const markup = render('en', { canExport: true, canImport: false });

    expect(markup).toContain('data-slot="dropdown-menu-trigger"');
    expect(recorded.items).toEqual([
      en.QuestionTransfer.export_csv,
      en.QuestionTransfer.export_json,
    ]);
    expect(markup).not.toContain(en.QuestionTransfer.import_action);
    // One group is empty, so there is nothing for a separator to divide.
    expect(markup).not.toContain('data-slot="dropdown-menu-separator"');
  });

  it('offers only the import item to a caller without question_bank.read', () => {
    const markup = render('en', { canExport: false, canImport: true });

    expect(markup).toContain('data-slot="dropdown-menu-trigger"');
    expect(recorded.items).toEqual([en.QuestionTransfer.import_action]);
    expect(markup).not.toContain(en.QuestionTransfer.export_csv);
    expect(markup).not.toContain(en.QuestionTransfer.export_json);
    expect(markup).not.toContain('data-slot="dropdown-menu-separator"');
  });

  it('renders no trigger at all for a caller who may neither export nor import', () => {
    const markup = render('en', { canExport: false, canImport: false });

    // Neither pair holds, so every item would be a 403 or a 404.
    expect(markup).toBe('');
    expect(recorded.trigger).toBeUndefined();
    expect(recorded.content).toBeUndefined();
    expect(recorded.items).toEqual([]);
  });
});

describe('question transfer items', () => {
  it('keeps export CSV, export JSON, then import, with a separator before import', () => {
    const markup = render('en');

    expect(recorded.items).toEqual([
      en.QuestionTransfer.export_csv,
      en.QuestionTransfer.export_json,
      en.QuestionTransfer.import_action,
    ]);

    const separator = markup.indexOf('data-slot="dropdown-menu-separator"');
    expect(separator).toBeGreaterThan(-1);
    expect(markup.indexOf(en.QuestionTransfer.export_json)).toBeLessThan(separator);
    expect(separator).toBeLessThan(markup.indexOf(en.QuestionTransfer.import_action));
  });

  it('renders no explanatory note above the items', () => {
    const markup = render('en');

    expect(markup).not.toContain('data-slot="dropdown-menu-label"');
    expect(markup).not.toContain('available to teaching staff');
  });
});

describe('question transfer click isolation', () => {
  it('stops a menu click at the trigger and at the content', () => {
    render('en');
    const cardClick = vi.fn();

    expect(clickThrough([boundaryOf(recorded.trigger), cardClick])).toBe(true);
    expect(clickThrough([boundaryOf(recorded.content), cardClick])).toBe(true);
    expect(cardClick).not.toHaveBeenCalled();
  });
});
