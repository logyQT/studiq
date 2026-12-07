/**
 * Render guard for the command palette's rows (#1789).
 *
 * cmdk filtered the deck name against the query the server matched over the
 * card text, so every row was dropped client-side. The palette must render the
 * server's ranked answer instead. There is no DOM harness in this repo, so the
 * primitives are recorders — the same static-render approach as
 * `action-menu.render.test.ts` — and the mocks let each state be pinned without
 * a browser.
 */

import type { SearchResult } from '@studiq/server/models/search.model';
import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSearch } from '@/components/layout/app-search';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const messages = { en, pl } as const;

type ItemProps = { value?: string; onSelect?: () => void; children?: React.ReactNode };

const captured = vi.hoisted(() => ({
  dialogs: [] as Record<string, unknown>[],
  groups: [] as { heading?: React.ReactNode }[],
  items: [] as ItemProps[],
  empties: [] as React.ReactNode[],
}));

const query = vi.hoisted(() => ({
  data: undefined as SearchResult[] | undefined,
  isLoading: false,
  isError: false,
}));

const push = vi.hoisted(() => vi.fn());

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  return {
    ...(await importOriginal<typeof Ui>()),
    CommandDialog(props: { children?: React.ReactNode } & Record<string, unknown>) {
      captured.dialogs.push(props);
      return react.createElement('div', { 'data-slot': 'command-dialog' }, props.children);
    },
    CommandList(props: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': 'command-list' }, props.children);
    },
    CommandInput(props: { placeholder?: string }) {
      return react.createElement('input', {
        'data-slot': 'command-input',
        placeholder: props.placeholder,
      });
    },
    CommandGroup(props: { heading?: React.ReactNode; children?: React.ReactNode }) {
      captured.groups.push({ heading: props.heading });
      return react.createElement(
        'div',
        { 'data-slot': 'command-group' },
        react.createElement('div', { 'data-slot': 'command-group-heading' }, props.heading),
        props.children,
      );
    },
    CommandItem(props: ItemProps) {
      captured.items.push(props);
      return react.createElement(
        'div',
        { 'data-slot': 'command-item', 'data-value': props.value },
        react.createElement('button', { type: 'button', onClick: props.onSelect }, props.children),
      );
    },
    CommandEmpty(props: { children?: React.ReactNode }) {
      captured.empties.push(props.children);
      return react.createElement('div', { 'data-slot': 'command-empty' }, props.children);
    },
  };
});

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
  }),
}));

vi.mock('@/hooks/use-debounce', () => ({
  useDebounce: () => 'Par',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));

function render(locale: 'en' | 'pl'): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(AppSearch),
    ),
  );
}

const results: SearchResult[] = [
  {
    type: 'flashcard',
    id: 'card-1',
    title: 'Pareto principle',
    subtitle: '80/20',
    decks: [{ id: 'deck-1', name: 'Biologia', href: '/app/flashcards/deck-1' }],
    rank: 1,
  },
  {
    type: 'flashcard',
    id: 'card-2',
    title: 'Photosynthesis',
    subtitle: 'Light',
    decks: [
      { id: 'deck-1', name: 'Biologia', href: '/app/flashcards/deck-1' },
      { id: 'deck-2', name: 'Botanika', href: '/app/flashcards/deck-2' },
    ],
    rank: 2,
  },
  {
    type: 'flashcard',
    id: 'card-3',
    title: 'Loose card',
    subtitle: 'No deck',
    decks: [],
    rank: 3,
  },
];

beforeEach(() => {
  captured.dialogs.length = 0;
  captured.groups.length = 0;
  captured.items.length = 0;
  captured.empties.length = 0;
  push.mockReset();
  query.data = results;
  query.isLoading = false;
  query.isError = false;
});

describe('app search palette', () => {
  it('renders the server answer instead of letting cmdk filter it', () => {
    render('en');

    expect(captured.dialogs).toHaveLength(1);
    expect(captured.dialogs[0]?.shouldFilter).toBe(false);
  });

  it('renders one group per result that carries a deck, headed by the card text', () => {
    const markup = render('en');

    expect(captured.groups.map((group) => group.heading)).toEqual([
      'Pareto principle',
      'Photosynthesis',
    ]);
    expect(markup).not.toContain('Loose card');
    expect(markup).toContain('Biologia');
    expect(markup).toContain('Botanika');
  });

  it('gives every item a unique value and opens its deck on select', () => {
    render('en');

    const values = captured.items.map((item) => item.value);
    expect(values).toHaveLength(3);
    expect(new Set(values).size).toBe(values.length);

    const selected = captured.items.at(-1);
    selected?.onSelect?.();
    expect(push).toHaveBeenCalledWith('/app/flashcards/deck-2');
  });

  it('renders the no-results copy, and not the error copy, for a successful empty answer', () => {
    query.data = [];

    const emptyEn = render('en');
    expect(emptyEn).toContain(en.DashboardLayout.search_no_results);
    expect(emptyEn).not.toContain(en.DashboardLayout.search_error);

    const emptyPl = render('pl');
    expect(emptyPl).toContain(pl.DashboardLayout.search_no_results);
    expect(emptyPl).not.toContain(pl.DashboardLayout.search_error);
  });

  it('renders the loading copy while no answer exists yet', () => {
    query.data = undefined;
    query.isLoading = true;

    const loading = render('en');
    expect(loading).toContain(en.DashboardLayout.search_loading);
    expect(loading).not.toContain(en.DashboardLayout.search_error);
    expect(loading).not.toContain(en.DashboardLayout.search_no_results);
  });

  it('renders the error copy for a failed request, which carries no data', () => {
    query.data = undefined;
    query.isError = true;

    const failedEn = render('en');
    expect(failedEn).toContain(en.DashboardLayout.search_error);
    expect(failedEn).not.toContain(en.DashboardLayout.search_no_results);
    expect(failedEn).not.toContain(en.DashboardLayout.search_loading);

    const failedPl = render('pl');
    expect(failedPl).toContain(pl.DashboardLayout.search_error);
    expect(failedPl).not.toContain(pl.DashboardLayout.search_no_results);
  });
});
