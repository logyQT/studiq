/**
 * Guard for the group row menu (#1801, slice B of #1799).
 *
 * The desktop table and the stacked list used to render the same four actions as
 * two hand-built icon rows, and the edit and delete dialogs sat inside the row
 * triggers. Both surfaces now render one `GroupRowMenu`, and each item asks the
 * screen to open a dialog. These tests hold that menu: the same item set and
 * order on both surfaces, the ownership, lock and report gates, and the click
 * boundary that keeps a menu click off the row underneath.
 *
 * There is no DOM here: the menu's handlers are read off the elements the kit
 * returns and walked the way React walks them, as in `action-menu.test.ts`.
 */

import { DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@studiq/ui';
import { Eye, Flag, Lock, Pencil, Trash2 } from 'lucide-react';
import { createTranslator } from 'next-intl';
import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { GroupRowMenu, type GroupRowMenuProps } from '@/components/groups/group-row-menu';
import { ActionMenu, type ActionMenuProps } from '@/components/shared/action-menu/action-menu';
import { type GroupManageVia, type GroupSummary } from '@/lib/group-detail';
import en from '@/i18n/messages/en.json';

const noop = () => {};
const t = createTranslator({ locale: 'en', messages: en, namespace: 'ManageGroupsPage' });

type Handlers = Partial<Pick<GroupRowMenuProps, 'onOpen' | 'onEdit' | 'onDelete' | 'onReport'>>;

function group(manageVia: GroupManageVia): GroupSummary {
  return {
    id: 'group-1',
    name: 'Biology 101',
    description: null,
    created_at: null,
    memberCount: 3,
    teacherCount: 1,
    manageVia,
  };
}

function menuProps(
  manageVia: GroupManageVia,
  touch = false,
  handlers: Handlers = {},
): ActionMenuProps {
  const tree = GroupRowMenu({
    group: group(manageVia),
    t,
    touch,
    onOpen: handlers.onOpen ?? noop,
    onEdit: handlers.onEdit ?? noop,
    onDelete: handlers.onDelete ?? noop,
    // An explicit `undefined` is how a caller says "no report dialog here".
    onReport: 'onReport' in handlers ? handlers.onReport : noop,
  });
  const menu = findDeep(tree, ActionMenu);
  if (!menu) throw new Error('the row renders no action menu');
  return menu.props;
}

/** The lock glyph the row shows, or `undefined` when it can be managed. */
function lockFor(manageVia: GroupManageVia): ReactElement | undefined {
  return findDeep(
    GroupRowMenu({
      group: group(manageVia),
      t,
      onOpen: noop,
      onEdit: noop,
      onDelete: noop,
      onReport: noop,
    }),
    Lock,
  );
}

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

interface SeenItem {
  label: string;
  icon: unknown;
  variant: string;
}

/** What the row menu renders, in order, with the separators in place. */
function itemRows(props: ActionMenuProps): Array<SeenItem | '|'> {
  const content = required(ActionMenu(props), DropdownMenuContent);
  return segments(childrenOf(content)).map((element) => {
    if (element.type === DropdownMenuSeparator) return '|';
    const item = propsOf(element);
    return {
      label: labelOf(element),
      icon: item.icon,
      variant: typeof item.variant === 'string' ? item.variant : 'default',
    };
  });
}

const labelsOf = (rows: Array<SeenItem | '|'>) =>
  rows.map((row) => (row === '|' ? '|' : row.label));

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

describe('group row menu', () => {
  it('offers the same items, order and icons on the table and the stacked list', () => {
    const table = itemRows(menuProps('group.manage'));
    const stacked = itemRows(menuProps('group.manage', true));

    expect(stacked).toEqual(table);
    expect(table).toEqual([
      { label: 'Edit', icon: Pencil, variant: 'default' },
      { label: 'Open group', icon: Eye, variant: 'default' },
      '|',
      { label: 'Report group', icon: Flag, variant: 'default' },
      '|',
      { label: 'Delete', icon: Trash2, variant: 'destructive' },
    ]);
  });

  it('sizes the stacked row to touch targets and leaves the table compact', () => {
    const stacked = menuProps('group.manage', true);
    const table = menuProps('group.manage');

    expect(stacked.touch).toBe(true);
    expect(table.touch).toBeFalsy();
    // The kit builds the fixed items; the report item is the row's own node, so
    // the row must pass the touch mode to it as well.
    expect(propsOf(stacked.secondary).touch).toBe(true);
    expect(propsOf(table.secondary).touch).toBeFalsy();
  });

  it('hides edit and delete without group.manage, and keeps open and report', () => {
    for (const manageVia of ['group.member.manage', null] as const) {
      const rows = itemRows(menuProps(manageVia));

      expect(labelsOf(rows), manageVia ?? 'not owned').toEqual(['Open group', '|', 'Report group']);
      expect(rows.some((row) => row !== '|' && row.variant === 'destructive')).toBe(false);
    }
  });

  it('shows the lock on a group someone else owns, and only there', () => {
    expect(lockFor(null)).toBeDefined();
    expect(lockFor('group.member.manage')).toBeUndefined();
    expect(lockFor('group.manage')).toBeUndefined();
  });

  it('renders no report item when the screen passes no handler', () => {
    expect(labelsOf(itemRows(menuProps('group.manage', false, { onReport: undefined })))).toEqual([
      'Edit',
      'Open group',
      '|',
      'Delete',
    ]);
  });

  it('stops a menu click at the trigger and at the content, so the row never sees it', () => {
    const rowClick = vi.fn();
    const tree = ActionMenu(menuProps('group.manage'));

    const trigger = required(tree, DropdownMenuTrigger);
    const content = required(tree, DropdownMenuContent);

    expect(clickThrough([onClickOf(trigger), rowClick])).toBe(true);
    expect(clickThrough([onClickOf(content), rowClick])).toBe(true);
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('routes every item to the handler that opens its dialog', () => {
    const onOpen = vi.fn<() => void>();
    const onEdit = vi.fn<() => void>();
    const onDelete = vi.fn<() => void>();
    const onReport = vi.fn<() => void>();

    const props = menuProps('group.manage', false, { onOpen, onEdit, onDelete, onReport });

    props.edit?.onSelect();
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    if (props.open?.mode !== 'view') throw new Error('the open item is not the view form');
    expect(props.open.label).toBe('Open group');
    props.open.onSelect();
    expect(onOpen).toHaveBeenCalledTimes(1);

    props.deleteAction?.onSelect();
    expect(onDelete).toHaveBeenCalledTimes(1);

    onSelectOf(props.secondary)();
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
