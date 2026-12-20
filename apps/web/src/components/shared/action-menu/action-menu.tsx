'use client';

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@studiq/ui';
import {
  ArrowRight,
  ChartColumn,
  CheckSquare,
  Eye,
  MoreVertical,
  Pencil,
  Share2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Children, Fragment, isValidElement, type MouseEvent, type ReactNode } from 'react';
import { SrLabel } from '@/components/shared/sr-label';
import { cn } from '@/lib/utils';

/**
 * The one app-specific row and card action menu.
 *
 * Composed from the `@studiq/ui` `DropdownMenu` primitives so every surface
 * shares one item shape, one icon size, one order and one trigger. A screen
 * fills the named slots; the kit renders them in that order and draws the
 * separators, so "select first, destructive last" cannot drift per call site.
 *
 * Previous menu bugs (#371, #1127, #1567) were fixed one call site at a time.
 * The kit holds those fixes once: the trigger and the content stop propagation,
 * every item icon is `size-4` with the item's own `gap-2`, and delete is always
 * `variant="destructive"` with `Trash2` behind a separator.
 *
 * `actionMenuTrigger` also covers the screen-level menu whose trigger carries
 * words (#1803): the same ghost chrome, the same boundary, named by its own
 * text. A menu whose sections do not fit the slots composes `stopMenuPropagation`
 * on its content, so its clicks stay off the surface underneath.
 */

/** An accessible name for the trigger; `k` is a key in the `A11y` namespace. */
export interface ActionMenuLabel {
  k: string;
  values?: Record<string, string | number>;
}

interface MenuEvent {
  stopPropagation: MouseEvent['stopPropagation'];
}

/**
 * Stops a menu interaction at the dropdown's own boundary.
 *
 * A menu is portaled to `body` but stays in the card's React subtree, so a click
 * inside still bubbles through the React tree to the card's `onClick` — which
 * navigates or toggles selection. React delivers a portal's events up the React
 * tree, not the DOM tree, so a DOM ancestor alone does not stop it. Stopping at
 * the trigger and at the content covers every item — including the ones a later
 * change adds — and keeps an open dialog from closing on the same click. Exported
 * for a menu whose sections do not fit the kit's slots: it still has to draw this
 * boundary on its own content (#1803).
 */
export function stopMenuPropagation(event: MenuEvent): void {
  event.stopPropagation();
}

/** The touch mode's item floor: 2.75rem is 44 px, the size of every touch target. */
const TOUCH_ITEM_CLASS = 'min-h-11';

/**
 * The items a slot really renders.
 *
 * `Children.toArray` counts a fragment element as one child even when the
 * fragment holds nothing, so a slot a caller wraps in `<>…</>` would make an
 * empty group look non-empty and draw a separator with no group above it
 * (#1802). A null-returning component is the same trap one level down: it has
 * no items, so it must not be passed as an element. Flatten the fragments here
 * and let the count speak for the items.
 */
function slotItems(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap((child) => {
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      return slotItems(child.props.children);
    }
    return [child];
  });
}

export interface ActionMenuItemProps {
  /**
   * The left-hand icon. A caller that renders no icon passes `null` and states
   * the reason in a comment at that call site. Omitting the prop is a type error.
   */
  icon: LucideIcon | null;
  onSelect: () => void;
  disabled?: boolean;
  variant?: 'default' | 'destructive';
  /** Extra item classes for the surface that owns the box; icon size and gap stay here. */
  className?: string;
  /**
   * The stacked mobile row's item floor. A caller-provided item sets it itself,
   * because the kit cannot add a class to a node it did not build.
   */
  touch?: boolean;
  children: ReactNode;
}

export function ActionMenuItem({
  icon: Icon,
  onSelect,
  disabled,
  variant = 'default',
  className,
  touch = false,
  children,
}: ActionMenuItemProps) {
  return (
    <DropdownMenuItem
      className={cn(className, touch && TOUCH_ITEM_CLASS)}
      variant={variant}
      disabled={disabled}
      onSelect={onSelect}
    >
      {Icon && <Icon className="size-4" aria-hidden="true" />}
      {children}
    </DropdownMenuItem>
  );
}

/**
 * An item whose action cannot run yet. It stays in the menu and keeps keyboard
 * focus, announces `aria-disabled`, ignores the action and shows the reason:
 * a hidden item does not explain itself, and a `disabled` one leaves the
 * keyboard order.
 */
export function ActionMenuUnavailableItem({
  icon: Icon,
  reason,
  children,
}: {
  icon: LucideIcon | null;
  reason: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          aria-disabled
          onSelect={(event) => {
            // Keep the open menu, and the focused reason, in place.
            event.preventDefault();
          }}
        >
          {Icon && <Icon className="size-4" aria-hidden="true" />}
          {children}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A submenu whose sub-trigger follows the item rule: the caller names the icon,
 * the kit sets its size and lets the primitive draw the chevron.
 */
export function ActionMenuSub({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Icon className="size-4" aria-hidden="true" />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>{children}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** An action the kit can render itself: the label, and what it does. */
interface ActionMenuAction {
  label: ReactNode;
  onSelect: () => void;
}

/**
 * The `open` slot: one variant carries the arrow and the word together, so a
 * caller cannot pair the manage arrow with a read label.
 */
export type ActionMenuOpen =
  | { mode: 'manage'; onSelect: () => void }
  | { mode: 'view'; label: ReactNode; onSelect: () => void };

export interface ActionMenuProps {
  /**
   * The calling screen's translator. The manage word resolves here, not from the
   * kit, so a page that overrides `common_manage` shows the same word in the menu
   * and in the card footer.
   */
  t: ReturnType<typeof useTranslations>;
  /** Accessible name of the three-dot trigger. */
  srLabel: ActionMenuLabel;
  /** Extra trigger classes; the box size stays with the screen that owns the row. */
  className?: string;
  /**
   * The stacked mobile row's item floor: every item the kit builds is at least
   * 44 px. Desktop menus omit it, so their items keep the kit's compact height.
   */
  touch?: boolean;
  align?: 'start' | 'end';
  /** Selection mode: `CheckSquare`, first. */
  select?: ActionMenuAction;
  /** Edit: `Pencil`, after select. */
  edit?: ActionMenuAction;
  /** Dedicated Share flow: `Share2`, after edit. */
  share?: ActionMenuAction;
  /** Nested Share submenu; replaces the direct Share item when present. */
  shareSubmenu?: ReactNode;
  /** Collection stats: `ChartColumn`, after share. */
  stats?: ActionMenuAction;
  /** The row's own page; the mode picks both the arrow and the word. */
  open?: ActionMenuOpen;
  /** Further edit and read actions, submenus included. */
  actions?: ReactNode;
  /** State toggles, export and transfer. */
  secondary?: ReactNode;
  /** Always rendered last, behind a separator, in the destructive style. */
  deleteAction?: ActionMenuAction & { disabled?: boolean };
}

/** The icon-only row trigger: a three-dot button named for the screen reader. */
interface ActionMenuIconTrigger {
  srLabel: ActionMenuLabel;
  /** Extra trigger classes; the box size stays with the screen that owns the row. */
  className?: string;
}

/**
 * The labelled trigger of a screen-level menu. The label is the accessible name,
 * so there is no screen-reader-only text, and the lead icon is optional.
 */
interface ActionMenuLabelledTrigger {
  label: ReactNode;
  icon?: LucideIcon;
  className?: string;
}

export type ActionMenuTriggerProps = ActionMenuIconTrigger | ActionMenuLabelledTrigger;

/**
 * The kit trigger, in its two forms: the row's three-dot button and the
 * screen-level button that carries words. Both draw the same boundary — a click
 * on the trigger never reaches the surface underneath.
 *
 * A builder, not a component: callers render `{actionMenuTrigger(props)}` so the
 * returned element tree holds the `DropdownMenuTrigger` primitive itself. A
 * wrapper component would hide that primitive from a caller that walks the tree.
 */
export function actionMenuTrigger(props: ActionMenuTriggerProps) {
  if ('label' in props) {
    const Icon = props.icon;
    return (
      <DropdownMenuTrigger asChild onClick={stopMenuPropagation}>
        <Button
          variant="ghost"
          size="sm"
          className={cn('shrink-0 text-muted-foreground hover:text-foreground', props.className)}
        >
          {Icon && <Icon className="size-4" aria-hidden="true" />}
          {props.label}
        </Button>
      </DropdownMenuTrigger>
    );
  }

  return (
    <DropdownMenuTrigger asChild onClick={stopMenuPropagation}>
      <Button
        variant="ghost"
        size="icon"
        className={cn(
          'h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground',
          props.className,
        )}
      >
        <MoreVertical className="size-4" aria-hidden="true" />
        <SrLabel k={props.srLabel.k} values={props.srLabel.values} />
      </Button>
    </DropdownMenuTrigger>
  );
}

export function ActionMenu({
  t,
  srLabel,
  className,
  touch = false,
  align = 'end',
  select,
  edit,
  share,
  shareSubmenu,
  stats,
  open,
  actions,
  secondary,
  deleteAction,
}: ActionMenuProps) {
  const sections = [
    {
      key: 'select',
      items: select
        ? [
            <ActionMenuItem
              key="select"
              icon={CheckSquare}
              touch={touch}
              onSelect={select.onSelect}
            >
              {select.label}
            </ActionMenuItem>,
          ]
        : [],
    },
    {
      key: 'actions',
      items: [
        edit ? (
          <ActionMenuItem key="edit" icon={Pencil} touch={touch} onSelect={edit.onSelect}>
            {edit.label}
          </ActionMenuItem>
        ) : null,
        shareSubmenu ? (
          <Fragment key="share-submenu">{shareSubmenu}</Fragment>
        ) : share ? (
          <ActionMenuItem key="share" icon={Share2} touch={touch} onSelect={share.onSelect}>
            {share.label}
          </ActionMenuItem>
        ) : null,
        stats ? (
          <ActionMenuItem key="stats" icon={ChartColumn} touch={touch} onSelect={stats.onSelect}>
            {stats.label}
          </ActionMenuItem>
        ) : null,
        open ? (
          <ActionMenuItem
            key="open"
            icon={open.mode === 'manage' ? ArrowRight : Eye}
            touch={touch}
            onSelect={open.onSelect}
          >
            {open.mode === 'manage' ? t('common_manage') : open.label}
          </ActionMenuItem>
        ) : null,
        ...slotItems(actions),
      ].filter((item) => item !== null),
    },
    { key: 'secondary', items: slotItems(secondary) },
    {
      key: 'delete',
      items: deleteAction
        ? [
            <ActionMenuItem
              key="delete"
              icon={Trash2}
              variant="destructive"
              touch={touch}
              onSelect={deleteAction.onSelect}
              disabled={deleteAction.disabled}
            >
              {deleteAction.label}
            </ActionMenuItem>,
          ]
        : [],
    },
  ].filter((section) => section.items.length > 0);

  return (
    <DropdownMenu>
      {actionMenuTrigger({ srLabel, className })}
      <DropdownMenuContent align={align} onClick={stopMenuPropagation}>
        {sections.map((section, index) => (
          <Fragment key={section.key}>
            {index > 0 && <DropdownMenuSeparator />}
            {section.items}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface CardActionMenuProps {
  /** The row's name, for the trigger's accessible name. */
  name: string;
  /** The row's translator: the kit owns the copy of the shared actions. */
  t: ReturnType<typeof useTranslations>;
  /** Enter selection mode; the kit also selects this row. */
  onSelect: () => void;
  onToggleSelect: () => void;
  /** The surface's noun for selection: `select_cards` unless a topic or bank is the row. */
  selectKey?: 'select_cards' | 'select_topics' | 'select_banks';
  /** Present when the caller may edit, which names the item `common_edit`. */
  edit?: () => void;
  /** Nested Share submenu; replaces a direct Share item. */
  shareSubmenu?: ReactNode;
  /** Open the collection stats surface, which names the item `common_stats`. */
  stats?: () => void;
  /** The row's own page. */
  open?: ActionMenuOpen;
  actions?: ReactNode;
  secondary?: ReactNode;
  /** Present when the caller may delete, which names the item `common_delete`. */
  onDelete?: () => void;
  /** The mobile row, or the desktop hover affordance. */
  placement: 'row' | 'hover';
  /** In selection mode the checkbox takes the trigger's place. */
  hidden?: boolean;
}

/**
 * The action menu of a grid card, in the two places a card shows it: the mobile
 * row (with the space the checkbox takes over) and the desktop hover corner.
 * Every card in a grid uses the same shape, so the placement lives here too.
 */
export function CardActionMenu({
  name,
  t,
  onSelect,
  onToggleSelect,
  selectKey = 'select_cards',
  edit,
  shareSubmenu,
  stats,
  open,
  actions,
  secondary,
  onDelete,
  placement,
  hidden,
}: CardActionMenuProps) {
  if (hidden) return placement === 'row' ? <div className="w-5 shrink-0" /> : null;

  const menu = (
    <ActionMenu
      t={t}
      srLabel={{ k: 'more_actions_for', values: { name } }}
      className={placement === 'row' ? '-mr-1' : undefined}
      select={{
        label: t(selectKey),
        onSelect: () => {
          onSelect();
          onToggleSelect();
        },
      }}
      edit={edit ? { label: t('common_edit'), onSelect: edit } : undefined}
      shareSubmenu={shareSubmenu}
      stats={stats ? { label: t('common_stats'), onSelect: stats } : undefined}
      open={open}
      actions={actions}
      secondary={secondary}
      deleteAction={onDelete ? { label: t('common_delete'), onSelect: onDelete } : undefined}
    />
  );

  if (placement === 'row') return menu;

  return (
    <div className="hover-capable:opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0 -mr-2">
      {menu}
    </div>
  );
}
