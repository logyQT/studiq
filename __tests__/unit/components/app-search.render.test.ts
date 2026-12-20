/**
 * Render guard for the command palette's rows (#1789) and its query reset (#1828).
 *
 * cmdk filtered the deck name against the query the server matched over the
 * card text, so every row was dropped client-side. The palette must render the
 * server's ranked answer instead. There is no DOM harness in this repo, so the
 * primitives are recorders — the same static-render approach as
 * `action-menu.render.test.ts` — and the mocks let each state be pinned without
 * a browser.
 *
 * A close has to be observable too, so `useState` is backed by a small store
 * (`paletteState`): each `render()` replays the component on the state the
 * previous step left behind. That is enough to type, close, reopen and assert
 * what a user sees; it is not a DOM.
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
type InputProps = { placeholder?: string; value?: string; onValueChange?: (value: string) => void };
type DialogProps = { shouldFilter?: boolean; onOpenChange?: (open: boolean) => void };

const captured = vi.hoisted(() => ({
  dialogs: [] as DialogProps[],
  groups: [] as { heading?: React.ReactNode }[],
  items: [] as ItemProps[],
  inputs: [] as InputProps[],
  empties: [] as React.ReactNode[],
}));

const query = vi.hoisted(() => ({
  data: undefined as SearchResult[] | undefined,
  isLoading: false,
  isError: false,
}));

/** The component's hook slots, kept across renders so a close can be replayed. */
const paletteState = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));

/** `true` makes the debounce real, so an empty query disables the search. */
const debounce = vi.hoisted(() => ({ passthrough: false }));

const push = vi.hoisted(() => vi.fn());

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    // The palette sets plain values only (no functional updates), so the store
    // replays a close faithfully without a DOM.
    useState(initial: unknown) {
      const slot = paletteState.index++;
      if (slot >= paletteState.slots.length) paletteState.slots[slot] = initial;
      const setValue = (next: unknown) => {
        paletteState.slots[slot] = next;
      };
      return [paletteState.slots[slot], setValue] as const;
    },
  };
});

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  return {
    ...(await importOriginal<typeof Ui>()),
    CommandDialog(props: DialogProps & { children?: React.ReactNode }) {
      captured.dialogs.push(props);
      return react.createElement('div', { 'data-slot': 'command-dialog' }, props.children);
    },
    CommandList(props: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': 'command-list' }, props.children);
    },
    CommandInput(props: InputProps) {
      captured.inputs.push(props);
      return react.createElement('input', {
        'data-slot': 'command-input',
        placeholder: props.placeholder,
        value: props.value,
        readOnly: true,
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
  useApiQuery: (options?: { enabled?: boolean }) => ({
    data: options?.enabled === false ? undefined : query.data,
    isLoading: query.isLoading,
    isError: query.isError,
  }),
}));

vi.mock('@/hooks/use-debounce', () => ({
  useDebounce: (value: string) => (debounce.passthrough ? value : 'Par'),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
}));

function render(locale: 'en' | 'pl'): string {
  captured.dialogs.length = 0;
  captured.groups.length = 0;
  captured.items.length = 0;
  captured.inputs.length = 0;
  captured.empties.length = 0;
  paletteState.index = 0;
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
  captured.inputs.length = 0;
  captured.empties.length = 0;
  paletteState.slots.length = 0;
  paletteState.index = 0;
  debounce.passthrough = false;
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

  it('lists decks, then topics, above the cards, and opens a topic on select', () => {
    query.data = [
      ...results,
      { type: 'topic', id: 't-1', title: 'Krebs cycle', cardCount: 3, href: '/t', rank: 1 },
      {
        type: 'deck',
        id: 'd-1',
        title: 'Anatomy',
        cardCount: 1,
        shared: true,
        href: '/d',
        rank: 1,
      },
    ];

    const markup = render('en');

    expect(captured.groups.map((group) => group.heading)).toEqual([
      en.Search.decks,
      en.Search.topics,
      'Pareto principle',
      'Photosynthesis',
    ]);
    expect(markup).toContain('1 card · shared with groups');
    expect(markup).toContain('3 cards');
    captured.items.find((item) => item.value === 'topic:t-1')?.onSelect?.();
    expect(push).toHaveBeenCalledWith('/t');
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

  it('clears the query when a row is selected, not only on Esc', () => {
    debounce.passthrough = true;

    render('en');
    captured.inputs.at(-1)?.onValueChange?.('Pareto');

    render('en');
    expect(captured.items.length).toBeGreaterThan(0);

    // A click reaches the item as `onSelect`, the dialog's select path.
    captured.items.at(-1)?.onSelect?.();

    const closed = render('en');
    expect(push).toHaveBeenCalledWith('/app/flashcards/deck-2');
    expect(captured.inputs.at(-1)?.value).toBe('');
    expect(captured.items).toHaveLength(0);
    expect(closed).not.toContain('Biologia');
  });

  it('starts empty after a close, so the next character begins a new query', () => {
    debounce.passthrough = true;

    render('en');
    captured.inputs.at(-1)?.onValueChange?.('Pareto');

    render('en');
    expect(captured.inputs.at(-1)?.value).toBe('Pareto');
    expect(captured.items.length).toBeGreaterThan(0);

    // Esc reaches the dialog as `onOpenChange(false)`.
    captured.dialogs.at(-1)?.onOpenChange?.(false);

    const reopened = render('en');
    expect(captured.inputs.at(-1)?.value).toBe('');
    expect(captured.groups).toHaveLength(0);
    expect(captured.items).toHaveLength(0);
    expect(reopened).not.toContain('Biologia');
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
