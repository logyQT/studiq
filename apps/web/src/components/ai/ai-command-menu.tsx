'use client';

import type { SlashCommand } from '@studiq/server/lib/ai/commands';
import {
  Command,
  CommandItem,
  CommandList,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@studiq/ui';
import { useTranslations } from 'next-intl';
import { type ReactNode, useEffect, useState } from 'react';

/** The ids the menu really rendered: the text field points at these, not at ids it chose. */
export interface RenderedMenuIds {
  list: string | undefined;
  active: string | undefined;
}

interface AiCommandMenuProps {
  open: boolean;
  commands: readonly SlashCommand[];
  /** The highlighted command. The composer owns it: focus stays in the text field. */
  activeName: string | undefined;
  onActiveChange: (name: string) => void;
  onSelect: (command: SlashCommand) => void;
  onDismiss: () => void;
  /** Called with the rendered ids of the list and the highlighted option whenever they change. */
  onIdsChange: (ids: RenderedMenuIds) => void;
  /** The element the menu opens above (the composer). */
  children: ReactNode;
}

/**
 * The slash-command menu above the composer. It is a listbox the text field points to
 * (`aria-activedescendant`), not a place focus moves to: the user keeps typing while it is open,
 * and the composer drives the arrows, Tab, Enter and Escape.
 */
export function AiCommandMenu({
  open,
  commands,
  activeName,
  onActiveChange,
  onSelect,
  onDismiss,
  onIdsChange,
  children,
}: AiCommandMenuProps) {
  const t = useTranslations('AiChatPage');
  // The popover content mounts after `open` turns true, so it is held in state: an effect that read a
  // ref on the first render would find nothing and never run again.
  const [content, setContent] = useState<HTMLDivElement | null>(null);

  // cmdk replaces the `id` of its list and its items with generated ones, so an id passed in would
  // not be the one in the DOM and `aria-controls` / `aria-activedescendant` would point at nothing.
  // The ids are read back from what was rendered, and re-read when the highlight or the items move.
  useEffect(() => {
    const root = content;
    if (!open || !root) {
      onIdsChange({ list: undefined, active: undefined });
      return undefined;
    }
    const sync = () =>
      onIdsChange({
        list: root.querySelector('[cmdk-list]')?.id || undefined,
        active: root.querySelector('[cmdk-item][aria-selected="true"]')?.id || undefined,
      });
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'id'],
    });
    return () => observer.disconnect();
  }, [open, content, onIdsChange]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
    >
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        ref={setContent}
        side="top"
        align="start"
        sideOffset={8}
        className="w-[min(24rem,calc(100vw-2rem))] p-1"
        // Focus stays in the text field, before the menu opens and after it closes.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <Command
          shouldFilter={false}
          value={activeName}
          onValueChange={onActiveChange}
          label={t('command_menu_label')}
        >
          {/* The listbox's own name: the `label` of Command only reaches a hidden element. */}
          <CommandList label={t('command_menu_label')}>
            {commands.map((command) => (
              <CommandItem
                key={command.name}
                value={command.name}
                // Keep the caret in the text field when the menu is clicked.
                onMouseDown={(event) => event.preventDefault()}
                onSelect={() => onSelect(command)}
                className="flex items-baseline gap-2"
              >
                <span className="font-mono text-sm">/{command.name}</span>
                <span className="text-xs text-muted-foreground">{t(command.argumentHintKey)}</span>
                <span className="ml-auto truncate text-xs text-muted-foreground">
                  {t(command.descriptionKey)}
                </span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
