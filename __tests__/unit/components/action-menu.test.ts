/**
 * Guard for the app-wide action-menu kit (#1771).
 *
 * Row menus were built one screen at a time, so the same actions had different
 * icons, gaps, orders and delete styles, and every call site copied the
 * `stopPropagation` plumbing that keeps a menu click off the card underneath
 * (#371, #1127, #1567). The kit holds those rules once; these tests hold the kit.
 *
 * A menu is portaled to `body` but stays in the card's React subtree, so React
 * delivers its click to the card next. There is no DOM here: the handlers are
 * read off the elements the kit returns and walked the way React walks them.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  Children,
  createElement,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@studiq/ui';
import { ChartColumn, CheckSquare, Eye, Pencil, Share2, Trash2 } from 'lucide-react';
import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionMenu,
  ActionMenuItem,
  actionMenuTrigger,
  CardActionMenu,
  stopMenuPropagation,
  type ActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { SrLabel } from '@/components/shared/sr-label';
import en from '@/i18n/messages/en.json';

const noop = () => {};
const t = createTranslator({ locale: 'en', messages: en, namespace: 'Common' });

function propsOf(node: ReactNode): Record<string, unknown> {
  if (!isValidElement<Record<string, unknown>>(node)) throw new Error('not an element');
  return node.props;
}

function childrenOf(node: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(node)) throw new Error('not an element');
  return node.props.children;
}

/** Every element below `node`, the node itself included. */
function findDeep(node: ReactNode, type: unknown): ReactElement | undefined {
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (node.type === type) return node;
    return findDeep(node.props.children, type);
  }
  // A string or number child is passed back by `Children.forEach`; only a
  // container (array, iterable) can hold the element being looked for.
  if (typeof node !== 'object' || node === null) return undefined;
  let found: ReactElement | undefined;
  Children.forEach(node, (child) => {
    found ??= findDeep(child, type);
  });
  return found;
}

function required(node: ReactNode, type: unknown): ReactElement {
  const element = findDeep(node, type);
  if (!element) throw new Error(`no element of type ${String(type)}`);
  return element;
}

/** The menu's own children, with section fragments unfolded. */
function segments(node: ReactNode): ReactElement[] {
  const list: ReactElement[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<{ children?: ReactNode }>(child)) return;
    if (child.type === Fragment) list.push(...segments(child.props.children));
    else list.push(child);
  });
  return list;
}

/** The visible label of an item: the text after its icon. */
function labelOf(node: ReactNode): string {
  return Children.toArray(childrenOf(node)).map(String).join('');
}

function iconOf(node: ReactNode): ReactElement<{ className?: string }> {
  const [icon] = Children.toArray(childrenOf(node));
  if (!isValidElement<{ className?: string }>(icon)) throw new Error('the item has no icon');
  return icon;
}

interface ClickEvent {
  stopped: boolean;
  stopPropagation: () => void;
}

type Handler = (event: ClickEvent) => void;

function onClickOf(node: ReactNode): Handler {
  if (!isValidElement<{ onClick?: Handler }>(node)) throw new Error('not an element');
  const handler = node.props.onClick;
  if (!handler) throw new Error('the element has no click handler');
  return handler;
}

function onSelectOf(node: ReactNode): () => void {
  if (!isValidElement<{ onSelect?: () => void }>(node)) throw new Error('not an item');
  const handler = node.props.onSelect;
  if (!handler) throw new Error('the item has no action');
  return handler;
}

/** Delivers one click to `handlers` in React's order, stopping where one stops. */
function clickThrough(handlers: Handler[]): boolean {
  const event: ClickEvent = {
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

const selectSlot = { label: 'Select Cards', onSelect: noop };
const editSlot = { label: 'Edit', onSelect: noop };

describe('action menu click isolation', () => {
  it('stops the click at the trigger and at the content, so the card never sees it', () => {
    const cardClick = vi.fn();
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for', values: { name: 'Deck' } },
      select: selectSlot,
      edit: editSlot,
      deleteAction: { label: 'Delete', onSelect: noop },
    });

    // The row menu's own trigger is the kit's, so a cursor click starts at the
    // same boundary as every other row menu.
    const trigger = actionMenuTrigger({
      srLabel: { k: 'more_actions_for', values: { name: 'Deck' } },
    });
    const boundary = required(trigger, DropdownMenuTrigger);
    const content = required(tree, DropdownMenuContent);

    // The card is the next handler after the kit's boundary: the portal keeps the
    // React ancestry, so a click that is not stopped here reaches the card.
    expect(clickThrough([onClickOf(boundary), cardClick])).toBe(true);
    expect(clickThrough([onClickOf(content), cardClick])).toBe(true);
    expect(cardClick).not.toHaveBeenCalled();

    // Both boundaries are the kit's one helper, so an item added later is covered.
    expect(onClickOf(boundary)).toBe(stopMenuPropagation);
    expect(onClickOf(content)).toBe(stopMenuPropagation);
  });

  it('wires the row menu to the kit trigger', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for', values: { name: 'Deck' } },
      edit: editSlot,
    });

    const trigger = required(tree, DropdownMenuTrigger);
    const label = required(trigger, SrLabel);

    expect(propsOf(trigger).onClick).toBe(stopMenuPropagation);
    expect(propsOf(label)).toEqual({ k: 'more_actions_for', values: { name: 'Deck' } });
  });

  it('still runs the item’s action', () => {
    const edit = vi.fn();
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      edit: { label: 'Edit', onSelect: edit },
    });

    onSelectOf(required(tree, ActionMenuItem))();

    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe('action menu order', () => {
  it('renders select, edit, toggles, delete with one separator between groups', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      select: selectSlot,
      edit: editSlot,
      secondary: createElement(ActionMenuItem, { icon: Eye, onSelect: noop }, 'Suspend'),
      deleteAction: { label: 'Delete', onSelect: noop },
    });

    const order = segments(childrenOf(required(tree, DropdownMenuContent))).map((element) =>
      element.type === DropdownMenuSeparator ? '|' : labelOf(element),
    );

    expect(order).toEqual(['Select Cards', '|', 'Edit', '|', 'Suspend', '|', 'Delete']);
  });

  it('renders Share and Stats after edit with their icons', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      select: selectSlot,
      edit: editSlot,
      share: { label: 'Share', onSelect: noop },
      stats: { label: 'Stats', onSelect: noop },
      deleteAction: { label: 'Delete', onSelect: noop },
    });

    const elements = segments(childrenOf(required(tree, DropdownMenuContent)));
    const order = elements.map((element) =>
      element.type === DropdownMenuSeparator ? '|' : labelOf(element),
    );
    const share = elements.find((element) => labelOf(element) === 'Share');
    const stats = elements.find((element) => labelOf(element) === 'Stats');

    expect(order).toEqual(['Select Cards', '|', 'Edit', 'Share', 'Stats', '|', 'Delete']);
    expect(share ? propsOf(share).icon : undefined).toBe(Share2);
    expect(stats ? propsOf(stats).icon : undefined).toBe(ChartColumn);
  });

  it('keeps destructive last behind a separator when the middle groups are empty', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      select: selectSlot,
      edit: undefined,
      secondary: undefined,
      deleteAction: { label: 'Delete', onSelect: noop },
    });

    const order = segments(childrenOf(required(tree, DropdownMenuContent))).map((element) =>
      element.type === DropdownMenuSeparator ? '|' : labelOf(element),
    );

    expect(order).toEqual(['Select Cards', '|', 'Delete']);
  });

  it('renders no edit or delete item when the caller has no permission', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      select: selectSlot,
      edit: undefined,
      deleteAction: undefined,
    });

    const items = segments(childrenOf(required(tree, DropdownMenuContent))).map(labelOf);

    expect(items).toEqual(['Select Cards']);
  });
});

describe('action menu item', () => {
  it('renders the delete slot as a destructive Trash2 item', () => {
    const tree = ActionMenu({
      t,
      srLabel: { k: 'more_actions_for' },
      deleteAction: { label: 'Delete', onSelect: noop },
    });

    const item = required(tree, ActionMenuItem);

    expect(propsOf(item).variant).toBe('destructive');
    expect(propsOf(item).icon).toBe(Trash2);
  });

  it('gives every item icon one size', () => {
    for (const icon of [CheckSquare, Pencil, Share2, ChartColumn, Eye, Trash2]) {
      const item = ActionMenuItem({ icon, onSelect: noop, children: 'Label' });
      expect(iconOf(item).props.className).toBe('size-4');
    }
  });

  it('renders no icon for the explicit iconless form', () => {
    const iconless = ActionMenuItem({ icon: null, onSelect: noop, children: 'Report' });
    expect(Children.toArray(childrenOf(iconless))).toEqual(['Report']);
  });
});

describe('card action menu select item', () => {
  it('enters selection mode and selects the card, once each and nothing else', () => {
    const onSelect = vi.fn<() => void>();
    const onToggleSelect = vi.fn<() => void>();
    const edit = vi.fn<() => void>();
    const onDelete = vi.fn<() => void>();

    const tree = CardActionMenu({
      name: 'Cell Biology',
      t,
      onSelect,
      onToggleSelect,
      edit,
      onDelete,
      placement: 'row',
    });

    if (!isValidElement<ActionMenuProps>(tree)) throw new Error('not the card menu');
    const select = tree.props.select;
    if (!select) throw new Error('the card menu has no select item');
    select.onSelect();

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(edit).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });
});

/**
 * The sweep itself: a surface that builds its own trigger or item is the class of
 * bug this kit removes, and it cannot come back silently.
 */
const KIT_ONLY_SURFACES = [
  'apps/web/src/components/flashcards/cards/deck-card.tsx',
  'apps/web/src/components/flashcards/cards/flashcard-card.tsx',
  'apps/web/src/components/flashcards/cards/topic-card.tsx',
  'apps/web/src/components/questions/cards/question-bank-card.tsx',
  'apps/web/src/components/questions/shared/question-table.tsx',
  'apps/web/src/components/flashcards/screens/deck-detail-screen.tsx',
  'apps/web/src/components/groups/group-row-menu.tsx',
];

const TRANSFER_SURFACE = 'apps/web/src/components/questions/shared/question-transfer.tsx';

function surfaceSource(...parts: string[]): string {
  return fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8');
}

describe.each(KIT_ONLY_SURFACES)('%s', (file) => {
  it('builds its menu from the kit instead of hand-rolling the trigger and items', () => {
    const text = surfaceSource(file);

    expect(text).toContain('ActionMenu');
    expect(text).not.toContain('DropdownMenu');
    expect(text).not.toContain('MoreVertical');
  });
});

describe(TRANSFER_SURFACE, () => {
  it('builds its items and its trigger from the kit', () => {
    const text = surfaceSource(TRANSFER_SURFACE);

    expect(text).toContain('actionMenuTrigger');
    expect(text).not.toContain('DropdownMenuTrigger');
    expect(text).not.toContain('DropdownMenuItem');
    expect(text).not.toContain('MoreVertical');
  });

  it('draws the kit boundary on the content its sections need', () => {
    expect(surfaceSource(TRANSFER_SURFACE)).toContain('onClick={stopMenuPropagation}');
  });
});
