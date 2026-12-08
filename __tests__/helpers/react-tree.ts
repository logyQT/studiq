import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';

/**
 * The one element of `type` in a static React tree.
 *
 * The unit environment has no DOM, so a frame's wiring is read from the tree it
 * returns: find the child component, then call the handler it was given.
 */
export function findElementOfType(node: ReactNode, type: unknown): ReactElement | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (node.type === type) return node;
  for (const child of Children.toArray(node.props.children)) {
    const found = findElementOfType(child, type);
    if (found) return found;
  }
  return null;
}
