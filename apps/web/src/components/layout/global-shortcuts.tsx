'use client';

import { guardedLeave } from '@/lib/leave-guard';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  SIDEBAR_KEYBOARD_SHORTCUT,
} from '@studiq/ui';
import { Keyboard } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useEntitlement } from '@/hooks/use-entitlement';
import { usePermission } from '@/hooks/use-permission';
import { type Space, visibleShortcuts } from '@/lib/nav-manifest';
import {
  createSequenceMatcher,
  DECK_NEW_CARD_KEY,
  deckIdFromPath,
  isApplePlatform,
  isIgnorableKeyEvent,
  isStudySessionPath,
  isTypingTarget,
  modifierLabels,
  NAV_SHORTCUTS,
  type NavShortcut,
  OPEN_SHORTCUTS_EVENT,
  overlayOpen,
  sequencesDisabled,
  shortcutArea,
} from '@/lib/shortcuts';
import { GRADING_SHORTCUT_KEYS, isGradingSheetPath } from '@/lib/grading-navigation';

const NO_SHORTCUTS: NavShortcut[] = [];

function Keycap({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex min-w-6 select-none items-center justify-center rounded border bg-muted px-1.5 py-0.5 text-xs font-medium text-foreground shadow-[0_1px_0_0_rgba(0,0,0,0.2)]">
      {children}
    </kbd>
  );
}

function Row({ keys, label, then }: { keys: string[]; label: string; then?: string }) {
  return (
    <li className="flex items-center justify-between gap-4 py-1.5">
      <span className="text-sm">{label}</span>
      <span className="flex shrink-0 items-center gap-1">
        {keys.map((key, i) => (
          <Fragment key={key}>
            {i > 0 && <span className="text-xs text-muted-foreground">{then}</span>}
            <Keycap>{key}</Keycap>
          </Fragment>
        ))}
      </span>
    </li>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      <ul className="divide-y">{children}</ul>
    </section>
  );
}

/**
 * Keyboard shortcuts of the dashboards (#665): `?` opens the help dialog, `g` then a letter goes
 * to a page of the current area. Nothing fires while typing, with a modifier held, behind an open
 * dialog or menu, or inside a study session (which has its own keys).
 */
export function GlobalShortcuts({ space }: { space: Space }) {
  const t = useTranslations('Shortcuts');
  const tGrading = useTranslations('EduGradingPage');
  const router = useRouter();
  const pathname = usePathname();
  const area = shortcutArea(pathname);
  const permission = usePermission();
  const entitlement = useEntitlement();
  const [open, setOpen] = useState(false);
  const [apple, setApple] = useState(false);
  const mod = modifierLabels(apple);

  const areaShortcuts = area ? NAV_SHORTCUTS[area] : NO_SHORTCUTS;
  // The dialog rows and the key handler read one list: a shortcut whose target
  // the nav hides is neither advertised nor armed (#1932).
  const nav = useMemo(
    () => visibleShortcuts(areaShortcuts, { permission, entitlement, space }),
    [areaShortcuts, permission, entitlement, space],
  );
  // One matcher per area: moving to another area forgets a half-typed sequence.
  const matcher = useMemo(() => createSequenceMatcher(nav), [nav]);

  const navDisabled = sequencesDisabled(pathname);
  const deckId = deckIdFromPath(pathname);

  useEffect(() => {
    setApple(isApplePlatform(navigator));
  }, []);

  // A half-typed `g` must not survive a route change, the dialog opening or closing, or the tab
  // losing the focus: the next letter would then navigate from under the user.
  useEffect(() => {
    matcher.reset();
    // `pathname` and `open` are reset triggers, not values the body reads.
  }, [matcher, pathname, open]);

  // The mouse swallows the keys a guard would see: `g`, click a menu open and closed, then `d`
  // still lands inside the timeout while no keydown ever reached the overlay check. Any pointer
  // press means the user moved on, so the pending prefix is dropped there too.
  useEffect(() => {
    const reset = () => matcher.reset();
    const onVisibility = () => {
      if (document.hidden) matcher.reset();
    };
    window.addEventListener('blur', reset);
    window.addEventListener('pointerdown', reset);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', reset);
      window.removeEventListener('pointerdown', reset);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [matcher]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpen);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // Something closer to the focus (the flashcard's own flip handler, an input, a menu) already
      // handled this key: it is not a shortcut, and the half-typed prefix must not survive it.
      if (e.defaultPrevented) {
        matcher.reset();
        return;
      }
      // A long press also cancels a pending prefix: holding `g` must not leave a half-typed
      // sequence armed. Typing, chords and IME composition cancel it too.
      if (e.repeat) {
        matcher.reset();
        return;
      }
      if (isIgnorableKeyEvent(e) || isTypingTarget(document.activeElement)) {
        matcher.reset();
        return;
      }

      if (e.key === '?') {
        // Another layer owns the key: drop any pending prefix instead of leaving it armed.
        if (overlayOpen() && !open) {
          matcher.reset();
          return;
        }
        e.preventDefault();
        setOpen((value) => !value);
        return;
      }

      if (open || overlayOpen() || navDisabled || !area) {
        matcher.reset();
        return;
      }
      const href = matcher.press(e.key);
      if (href) {
        e.preventDefault();
        guardedLeave(() => router.push(href));
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [area, matcher, navDisabled, open, router]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <Group title={t('group_general')}>
            <Row keys={['?']} label={t('help')} />
            <Row keys={[mod.ctrl, 'K']} label={t('search')} then="+" />
            <Row keys={['/']} label={t('search_slash')} />
            <Row keys={['Esc']} label={t('close')} />
            <Row
              keys={[mod.ctrl, SIDEBAR_KEYBOARD_SHORTCUT.toUpperCase()]}
              label={t('sidebar_toggle')}
              then="+"
            />
            {/* `n` is handled by the deck screen only, so the row appears only there. */}
            {deckId && <Row keys={[DECK_NEW_CARD_KEY.toUpperCase()]} label={t('new_card')} />}
          </Group>

          {/* Hidden where sequences do nothing by design (the study session), so the dialog never
              advertises a shortcut the handler refuses to run. */}
          {area && !navDisabled && (
            <Group title={t('group_nav')}>
              {nav.map((shortcut) => (
                <Row
                  key={shortcut.sequence}
                  keys={shortcut.sequence.split(' ').map((k) => k.toUpperCase())}
                  label={t(`nav.${shortcut.labelKey}`)}
                  then={t('then')}
                />
              ))}
            </Group>
          )}

          {isGradingSheetPath(pathname) && (
            <Group title={tGrading('shortcuts_group')}>
              <Row keys={[GRADING_SHORTCUT_KEYS.previous]} label={tGrading('previous_attempt')} />
              <Row keys={[GRADING_SHORTCUT_KEYS.next]} label={tGrading('next_attempt')} />
              <Row keys={[GRADING_SHORTCUT_KEYS.nextUngraded]} label={tGrading('next_ungraded')} />
            </Group>
          )}

          {/* Session keys act only inside a session, so the group appears only there. */}
          {isStudySessionPath(pathname) && (
            <Group title={t('group_study')}>
              <Row keys={['Space']} label={t('study_flip')} />
              <Row keys={['Enter']} label={t('study_flip_enter')} />
              <Row keys={['1–4']} label={t('study_rate')} />
              <Row keys={['P']} label={t('study_audio')} />
              <Row keys={[mod.alt, 'K']} label={t('study_panel')} then="+" />
            </Group>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Header button that opens the shortcuts dialog (the `?` key does the same). */
export function ShortcutsButton() {
  const t = useTranslations('Shortcuts');
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      title={t('button_title')}
      aria-label={t('button_title')}
      aria-keyshortcuts="?"
      onClick={() => window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT))}
    >
      <Keyboard className="size-4" aria-hidden="true" />
    </Button>
  );
}
