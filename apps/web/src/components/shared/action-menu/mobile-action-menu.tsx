'use client';

import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@studiq/ui';
import { type LucideIcon, MoreVertical } from 'lucide-react';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { ActionMenuItem } from '@/components/shared/action-menu/action-menu';
import { SrLabel } from '@/components/shared/sr-label';

/** One action of the page menu: what it says, its icon, and what it does. */
export interface MobileAction {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}

/** The touch floor each action holds: 44px, the size the slice promises. */
const TOUCH_ITEM = 'min-h-11';

/** Anything that can take the focus; `HTMLElement` fits without a cast. */
type Focusable = { focus: () => void };

/** The #1718 close step: the menu hands the focus back to the button that opened it. */
export function focusTrigger(trigger: Focusable | null) {
  trigger?.focus();
}

/**
 * Tab moves through the open menu's actions, wrapping at both ends.
 *
 * The primitive swallows Tab while a menu is open, and #1718 asks for Tab *or*
 * the arrow keys to reach every action in order. Arrow keys, Home and End keep
 * the primitive's own handling; Escape still closes the menu.
 */
function cycleOnTab(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'Tab') return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([data-disabled])'),
  );
  if (items.length === 0) return;
  event.preventDefault();
  const current = items.findIndex((item) => item === document.activeElement);
  const step = event.shiftKey ? -1 : 1;
  items[(current + step + items.length) % items.length]?.focus();
}

/** The actions of a page menu, in the caller's order, as kit items. */
export function MobileActionItems({ actions }: { actions: MobileAction[] }) {
  return (
    <>
      {actions.map((action) => (
        <ActionMenuItem
          key={action.label}
          icon={action.icon}
          onSelect={action.onClick}
          className={TOUCH_ITEM}
        >
          {action.label}
        </ActionMenuItem>
      ))}
    </>
  );
}

/**
 * The page-action trigger of a small surface: one three-dot button that opens the
 * kit menu, in place of the radial speed dial (#1802).
 *
 * It is in flow, not floating: the caller puts it at the top-right of the
 * surface, aligned with the title line, the way every card-row trigger sits.
 * The kit owns the item shape; this adds the 44px box, the 44px actions and the
 * keyboard rules — a menu of actions opens on its first action, Tab and the
 * arrow keys reach each one, Escape closes it, and the focus returns to the
 * trigger (#1718).
 */
export function MobileActionMenu({ actions }: { actions: MobileAction[] }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  // A parent effect runs after the menu's own focus effect, so the first action
  // wins deterministically. The primitive focuses the menu box instead.
  useEffect(() => {
    if (!open) return;
    contentRef.current
      ?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')
      ?.focus();
  }, [open]);

  if (actions.length === 0) return null;

  return (
    <div data-mobile-actions>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="icon"
            className="size-11 rounded-md text-muted-foreground hover:text-foreground"
          >
            <MoreVertical className="size-5" aria-hidden="true" />
            <SrLabel k="mobile_actions" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          ref={contentRef}
          side="bottom"
          align="end"
          className="min-w-56"
          onKeyDown={cycleOnTab}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            focusTrigger(triggerRef.current);
          }}
        >
          <MobileActionItems actions={actions} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
