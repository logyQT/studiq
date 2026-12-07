'use client';

import { Sparkles } from 'lucide-react';
import { ActionMenuItem } from '@/components/shared/action-menu/action-menu';

/**
 * The width Tailwind's `sm:` utilities stop applying below, as a query the deck
 * header can ask at runtime. `useMediaQuery` needs a number, and 640 px is the
 * breakpoint `sm:hidden` compiles to.
 */
export const BELOW_SM_QUERY = '(max-width: 639px)';

interface DeckAgentActionProps {
  /** The `ai.chat` entitlement, the same gate the toolbar button uses. */
  canGenerate: boolean;
  /** The deck update permission, the same gate the toolbar button uses. */
  canUpdateDeck: boolean;
  /** `useMediaQuery(BELOW_SM_QUERY)`; `null` is the server render. */
  isPhone: boolean | null;
  label: string;
  onSelect: () => void;
}

/**
 * "Create with Agent" in the deck header's actions group, below `sm` only
 * (#1802 correction). At `sm` and up the toolbar already shows the same action,
 * so the entry hides there instead of duplicating it.
 */
export function DeckAgentAction({
  canGenerate,
  canUpdateDeck,
  isPhone,
  label,
  onSelect,
}: DeckAgentActionProps) {
  if (isPhone !== true || !canGenerate || !canUpdateDeck) return null;

  return (
    <ActionMenuItem icon={Sparkles} onSelect={onSelect}>
      {label}
    </ActionMenuItem>
  );
}
