'use client';

import { Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';
import { ActionMenuItem } from '@/components/shared/action-menu/action-menu';

/**
 * The width range Tailwind's `sm:` utilities stop applying below: `sm` is 40rem,
 * and a range query is its exact complement, fractional widths included (a
 * `max-width: 639px` query would leave 639.5 px inside both states).
 */
export const BELOW_SM_QUERY = '(width < 40rem)';

interface DeckAgentActionProps {
  /** The `ai.chat` entitlement, the same gate the toolbar button uses. */
  canGenerate: boolean;
  /** The deck update permission, the same gate the toolbar button uses. */
  canUpdateDeck: boolean;
  /** The flashcard create permission, the same gate the toolbar button uses. */
  canCreateCard: boolean;
  /** `useMediaQuery(BELOW_SM_QUERY)`; `null` is the server render. */
  isPhone: boolean | null;
  label: string;
  onSelect: () => void;
}

/**
 * "Create with Agent" in the deck header's actions group, below `sm` only
 * (#1802 correction). At `sm` and up the toolbar already shows the same action,
 * so the entry hides there instead of duplicating it.
 *
 * The gate is the toolbar button's, all three parts: the `ai.chat` entitlement,
 * the deck update permission and the flashcard create permission. The toolbar
 * asks for the create permission too, so an entry without it would offer an
 * action the desktop user does not have.
 *
 * A function, not a component: the action-menu kit counts one item per child,
 * so a component that returns `null` still leaves its group non-empty and the
 * kit draws a separator above the next group. Returning the node or `null` here
 * lets the kit see the real item count.
 */
export function deckAgentAction({
  canGenerate,
  canUpdateDeck,
  canCreateCard,
  isPhone,
  label,
  onSelect,
}: DeckAgentActionProps): ReactNode {
  if (isPhone !== true || !canGenerate || !canUpdateDeck || !canCreateCard) return null;

  return (
    <ActionMenuItem icon={Sparkles} onSelect={onSelect}>
      {label}
    </ActionMenuItem>
  );
}
