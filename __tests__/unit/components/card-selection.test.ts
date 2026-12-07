/**
 * Guard for the selection checkbox on the shared card chrome (#1771, review R2-2).
 *
 * A checkbox click bubbles to the card, whose own click toggles selection, so
 * the deck and topic cards toggled twice per click. `CardRow` and `CardPanel`
 * stop the click at the checkbox wrapper. This test delivers one checkbox
 * activation and then the click, and fails if the wrapper stops doing it.
 */

import { Checkbox } from '@studiq/ui';
import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { CardPanel } from '@/components/shared/card-panel';
import { CardRow } from '@/components/shared/card-row';

type ClickEvent = {
  stopped: boolean;
  stopPropagation: () => void;
};

/** Every prop shape a card row or panel puts on the nodes this test walks. */
interface ElementProps {
  children?: ReactNode;
  role?: string;
  onClick?: (event: ClickEvent) => void;
  onCheckedChange?: () => void;
}

function findAll(
  node: ReactNode,
  match: (element: ReactElement<ElementProps>) => boolean,
): ReactElement<ElementProps> | undefined {
  if (isValidElement<ElementProps>(node)) {
    if (match(node)) return node;
    return findAll(node.props.children, match);
  }
  if (typeof node !== 'object' || node === null) return undefined;
  let found: ReactElement<ElementProps> | undefined;
  Children.forEach(node, (child) => {
    found ??= findAll(child, match);
  });
  return found;
}

function byRole(node: ReactNode, role: string): ReactElement<ElementProps> {
  const element = findAll(node, (candidate) => candidate.props.role === role);
  if (!element) throw new Error(`no element with role ${role}`);
  return element;
}

function byType(node: ReactNode, type: unknown): ReactElement<ElementProps> {
  const element = findAll(node, (candidate) => candidate.type === type);
  if (!element) throw new Error(`no element of type ${String(type)}`);
  return element;
}

const cases = [
  {
    name: 'CardRow',
    tree: (onToggleSelect: () => void) =>
      CardRow({
        id: 'deck-1',
        title: 'Deck',
        count: '3',
        glyph: 'deck',
        isSelecting: true,
        isSelected: false,
        onToggleSelect,
        menu: null,
      }),
  },
  {
    name: 'CardPanel',
    tree: (onToggleSelect: () => void) =>
      CardPanel({
        id: 'deck-1',
        title: 'Deck',
        glyph: 'deck',
        isSelecting: true,
        isSelected: false,
        onToggleSelect,
        menu: null,
        children: null,
      }),
  },
];

describe.each(cases)('$name selection checkbox', ({ tree }) => {
  it('toggles selection once even though the card also handles the click', () => {
    const onToggleSelect = vi.fn<() => void>();
    const root = tree(onToggleSelect);

    // One checkbox activation changes the selection once.
    const change = byType(root, Checkbox).props.onCheckedChange;
    if (!change) throw new Error('the checkbox has no change handler');
    change();

    // The card's own handler toggles again if the click reaches it.
    const cardClick = vi.fn<() => void>(() => {
      onToggleSelect();
    });
    const event: ClickEvent = {
      stopped: false,
      stopPropagation() {
        event.stopped = true;
      },
    };
    const guard = byRole(root, 'presentation').props.onClick;
    if (!guard) throw new Error('the checkbox wrapper has no click handler');
    guard(event);
    if (!event.stopped) cardClick();

    expect(cardClick).not.toHaveBeenCalled();
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
  });
});
