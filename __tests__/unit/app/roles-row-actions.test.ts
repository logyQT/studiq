/**
 * Guard for the roles row menu (#1804, slice C of #1799).
 *
 * The row used to repeat three icon buttons and wrap two `DialogTrigger`s in the
 * table body. It now goes through the app-wide action-menu kit, and the dialogs
 * live on the screen: these tests hold the item set for a normal and a system
 * role, the handler each item fires, the click boundary, and the absence of a
 * dialog trigger inside the menu.
 */

import fs from 'node:fs';
import { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import {
  DialogTrigger,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@studiq/ui';
import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { RoleRowActions } from '@/app/(frontend)/manage/roles/role-row-actions';
import { ActionMenu } from '@/components/shared/action-menu/action-menu';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const noop = () => {};

/** A page translator with `Common` folded in, as `mergeCommon` hands it to the page. */
function translator(locale: 'en' | 'pl') {
  const messages = locale === 'en' ? en : pl;
  return createTranslator({
    locale,
    messages: { ...messages.Common, ...messages.ManageRolesPage },
  });
}

function findDeep(node: ReactNode, type: unknown): ReactElement | undefined {
  if (isValidElement<{ children?: ReactNode }>(node)) {
    if (node.type === type) return node;
    return findDeep(node.props.children, type);
  }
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

function childrenOf(node: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(node)) throw new Error('not an element');
  return node.props.children;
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

interface RowActionProps {
  isSystem?: boolean;
  onPermissions?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  messageLocale?: 'en' | 'pl';
  roleName?: string;
}

/**
 * The tree the screen renders for one row. `RoleRowActions` returns the kit's
 * element, so the kit itself is called with those props to reach the items.
 */
function menu({
  isSystem = false,
  onPermissions = noop,
  onEdit = noop,
  onDelete = noop,
  messageLocale = 'en',
  roleName = 'Assistant',
}: RowActionProps = {}): ReactElement {
  const t = translator(messageLocale);
  const element = RoleRowActions({ roleName, isSystem, t, onPermissions, onEdit, onDelete });
  if (!isValidElement<Parameters<typeof ActionMenu>[0]>(element)) throw new Error('not the kit');
  return ActionMenu(element.props);
}

/** The menu's order, separators included: `|` marks a group boundary. */
function order(tree: ReactElement): string[] {
  return segments(childrenOf(required(tree, DropdownMenuContent))).map((element) =>
    element.type === DropdownMenuSeparator ? '|' : labelOf(element),
  );
}

function item(tree: ReactElement, label: string): ReactElement {
  const found = segments(childrenOf(required(tree, DropdownMenuContent))).find(
    (element) => element.type !== DropdownMenuSeparator && labelOf(element) === label,
  );
  if (!found) throw new Error(`no menu item named ${label}`);
  return found;
}

function onSelectOf(node: ReactNode): () => void {
  if (!isValidElement<{ onSelect?: () => void }>(node)) throw new Error('not an item');
  const handler = node.props.onSelect;
  if (!handler) throw new Error('the item has no action');
  return handler;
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

describe('role row menu', () => {
  it('offers permissions, edit and delete to a custom role, destructive last', () => {
    const tree = menu();

    expect(order(tree)).toEqual(['Edit', 'Permissions', '|', 'Delete']);
    expect(item(tree, 'Delete')).toHaveProperty('props.variant', 'destructive');
  });

  it('omits delete for a system role instead of disabling it', () => {
    const tree = menu({ isSystem: true });

    expect(order(tree)).toEqual(['Edit', 'Permissions']);
  });

  it('names every item in the page language', () => {
    const tree = menu({ messageLocale: 'pl' });

    expect(order(tree)).toEqual(['Edytuj', 'Uprawnienia', '|', 'Usuń']);
  });

  it('fires the handler its own item names', () => {
    const onPermissions = vi.fn<() => void>();
    const onEdit = vi.fn<() => void>();
    const onDelete = vi.fn<() => void>();
    const tree = menu({ onPermissions, onEdit, onDelete });

    onSelectOf(item(tree, 'Edit'))();
    onSelectOf(item(tree, 'Permissions'))();
    onSelectOf(item(tree, 'Delete'))();

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onPermissions).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('stops a menu click before the table row sees it', () => {
    const rowClick = vi.fn<Handler>();
    const tree = menu();

    expect(clickThrough([onClickOf(required(tree, DropdownMenuTrigger)), rowClick])).toBe(true);
    expect(clickThrough([onClickOf(required(tree, DropdownMenuContent)), rowClick])).toBe(true);
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('keeps every dialog trigger out of the menu', () => {
    expect(findDeep(menu(), DialogTrigger)).toBeUndefined();
  });
});

describe('roles page dialogs', () => {
  const SOURCE = fs.readFileSync('apps/web/src/app/(frontend)/manage/roles/page.tsx', 'utf8');

  /** The table and its rows: the region the dialogs left. */
  const ROWS = SOURCE.slice(SOURCE.indexOf('<Table'), SOURCE.indexOf('</Card>'));

  it('renders the edit and delete dialogs once, on the screen', () => {
    expect(SOURCE.match(/open=\{editing !== null\}/g)).toHaveLength(1);
    expect(SOURCE.match(/open=\{deleting !== null\}/g)).toHaveLength(1);
    expect(ROWS, 'no dialog trigger remains in the rows').not.toContain('DialogTrigger');
    expect(ROWS, 'no dialog copy remains in the rows').not.toContain("t('delete_title')");
    expect(ROWS, 'no dialog copy remains in the rows').not.toContain("t('edit_title')");
  });

  it('lets a row name its role and nothing else', () => {
    expect(SOURCE).toContain('onEdit={() => setEditing(role)}');
    expect(SOURCE).toContain('onDelete={() => setDeleting(role)}');
  });

  it('keeps the actions cell at the trailing edge and adds no alignment of its own', () => {
    expect(SOURCE).toContain('<TableCell className="text-right">');
    // The cell centres the trigger from the primitive's default; a vertical
    // alignment here would take the trigger off the row's centre line.
    expect(SOURCE, 'the actions cell does not override the cell alignment').not.toMatch(
      /align-(top|bottom|baseline)|self-(start|end)/,
    );
  });
});
