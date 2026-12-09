/**
 * The kit's blocked-item shape (#1843): a caller whose action cannot run yet
 * keeps the item in the menu, focusable and announced as `aria-disabled`, and
 * states the reason. The main kit guard lives in `action-menu.test.ts`; this
 * file covers the one additive shape and stays out of that file's hot lines.
 */

import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { DropdownMenuItem, TooltipContent } from '@studiq/ui';
import { Pencil } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { ActionMenuUnavailableItem } from '@/components/shared/action-menu/action-menu';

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

function propsOf(node: ReactNode): Record<string, unknown> {
  if (!isValidElement<Record<string, unknown>>(node)) throw new Error('not an element');
  return node.props;
}

function childrenOf(node: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(node)) throw new Error('not an element');
  return node.props.children;
}

describe('action menu unavailable item', () => {
  it('keeps a blocked action in the menu, focusable, and states the reason', () => {
    const tree = ActionMenuUnavailableItem({
      icon: Pencil,
      reason: 'Save your changes first',
      children: 'Duplicate',
    });

    const item = required(tree, DropdownMenuItem);

    // `aria-disabled`, not `disabled`: the item keeps keyboard focus.
    expect(propsOf(item)['aria-disabled']).toBe(true);
    expect(propsOf(item).disabled).toBeUndefined();

    const event = {
      defaultPrevented: false,
      preventDefault() {
        event.defaultPrevented = true;
      },
    };
    const onSelect = propsOf(item).onSelect;
    if (typeof onSelect !== 'function') throw new Error('the item has no action');
    Reflect.apply(onSelect, undefined, [event]);
    expect(event.defaultPrevented).toBe(true);

    expect(childrenOf(required(tree, TooltipContent))).toBe('Save your changes first');
  });
});
