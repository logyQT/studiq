import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIDEBAR_KEYBOARD_SHORTCUT } from '@studiq/ui';
import { describe, expect, it } from 'vitest';
import { type NavGates, visibleShortcuts } from '@/lib/nav-manifest';
import {
  createSequenceMatcher,
  deckIdFromPath,
  isApplePlatform,
  isIgnorableKeyEvent,
  isStudySessionPath,
  isTypingTarget,
  modifierLabels,
  NAV_SHORTCUTS,
  overlayOpen,
  type ShortcutArea,
  sequencesDisabled,
  shortcutArea,
} from '@/lib/shortcuts';

// #665: keyboard shortcuts and the `?` dialog. The pure parts are the sequence matcher, the
// guard against typing, and the table of "go to" shortcuts.

const nav = NAV_SHORTCUTS.app;

const read = (path: string) => readFileSync(path, 'utf8');

/** Both checkers pass, so only the space decides. */
const shortcutGates = (space: NavGates['space']): NavGates => ({
  permission: () => true,
  entitlement: () => true,
  space,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isShortcutArea(key: string): key is ShortcutArea {
  return key in NAV_SHORTCUTS;
}

/** Parses one message file; `JSON.parse` is untyped, so the payload stays `unknown`. */
function readMessages(locale: string): unknown {
  return JSON.parse(
    readFileSync(join(process.cwd(), `apps/web/src/i18n/messages/${locale}.json`), 'utf8'),
  );
}

/** One key from a message namespace, failing loudly when the file no longer has it. */
function messageValue(messages: unknown, namespace: string, key: string): unknown {
  if (!isRecord(messages)) throw new Error('the message file is not an object');
  const entries = messages[namespace];
  if (!isRecord(entries)) throw new Error(`${namespace} is missing from the message file`);
  return entries[key];
}

/** `Shortcuts.nav` as a label map. */
function navLabels(messages: unknown): Record<string, string> {
  if (!isRecord(messages)) throw new Error('the message file is not an object');
  const shortcuts = messages.Shortcuts;
  if (!isRecord(shortcuts)) throw new Error('Shortcuts is missing from the message file');
  const labels = shortcuts.nav;
  if (!isRecord(labels)) throw new Error('Shortcuts.nav is missing from the message file');

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value !== 'string') throw new Error(`Shortcuts.nav.${key} is not a string`);
    result[key] = value;
  }
  return result;
}

describe('createSequenceMatcher', () => {
  it('returns the href when the second key completes a sequence', () => {
    const m = createSequenceMatcher(nav);
    expect(m.press('g')).toBeNull();
    expect(m.press('d')).toBe('/app/flashcards');
  });

  it('is case-insensitive', () => {
    const m = createSequenceMatcher(nav);
    m.press('G');
    expect(m.press('D')).toBe('/app/flashcards');
  });

  it('forgets the first key after the timeout', () => {
    let now = 1000;
    const m = createSequenceMatcher(nav, 1000, () => now);
    m.press('g');
    now += 1001;
    expect(m.press('d')).toBeNull();
  });

  it('still matches right at the timeout', () => {
    let now = 1000;
    const m = createSequenceMatcher(nav, 1000, () => now);
    m.press('g');
    now += 1000;
    expect(m.press('d')).toBe('/app/flashcards');
  });

  it('does nothing for a key that starts no sequence', () => {
    const m = createSequenceMatcher(nav);
    expect(m.press('x')).toBeNull();
    expect(m.press('d')).toBeNull();
  });

  it('drops a wrong second key and does not match it later', () => {
    const m = createSequenceMatcher(nav);
    m.press('g');
    expect(m.press('x')).toBeNull();
    expect(m.press('d')).toBeNull();
  });

  it('lets a repeated first key start a new sequence (g g)', () => {
    const m = createSequenceMatcher(nav);
    m.press('g');
    m.press('g');
    expect(m.press('s')).toBe('/app/study/learn');
  });

  it('matches again after a completed sequence', () => {
    const m = createSequenceMatcher(nav);
    m.press('g');
    m.press('h');
    expect(m.press('d')).toBeNull();
    m.press('g');
    expect(m.press('q')).toBe('/app/questions');
  });

  it('can be reset', () => {
    const m = createSequenceMatcher(nav);
    m.press('g');
    m.reset();
    expect(m.press('d')).toBeNull();
  });

  it('uses the shortcuts of the given area only', () => {
    const edu = createSequenceMatcher(NAV_SHORTCUTS.edu);
    edu.press('g');
    expect(edu.press('z')).toBe('/edu/quizzes');
    edu.press('g');
    expect(edu.press('s')).toBeNull();
  });
});

/**
 * The unit environment has no DOM, so tests hand the code structural stand-ins.
 * These two helpers are the single place that crosses that boundary.
 */
function elementStub(node: object): Element {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- no DOM in the unit env; the stub answers every member the code reads
  return node as Element;
}

function rootStub(node: object): ParentNode {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- no DOM in the unit env; the stub answers every member the code reads
  return node as ParentNode;
}

const el = (tag: string, attrs: Record<string, string> = {}) =>
  elementStub({
    tagName: tag.toUpperCase(),
    isContentEditable: attrs.contenteditable === 'true',
    getAttribute: (name: string) => attrs[name] ?? null,
  });

describe('isTypingTarget', () => {
  it.each(['input', 'textarea', 'select'])('is true for <%s>', (tag) => {
    expect(isTypingTarget(el(tag))).toBe(true);
  });

  it('is true for rich-text editors and ARIA text boxes', () => {
    expect(isTypingTarget(el('div', { contenteditable: 'true' }))).toBe(true);
    expect(isTypingTarget(el('div', { role: 'textbox' }))).toBe(true);
    expect(isTypingTarget(el('div', { role: 'combobox' }))).toBe(true);
    expect(isTypingTarget(el('div', { role: 'searchbox' }))).toBe(true);
  });

  it('is false for buttons, links, the body and nothing', () => {
    expect(isTypingTarget(el('button'))).toBe(false);
    expect(isTypingTarget(el('a'))).toBe(false);
    expect(isTypingTarget(el('body'))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(undefined)).toBe(false);
  });
});

describe('shortcutArea', () => {
  it.each([
    ['/app', 'app'],
    ['/app/study/learn', 'app'],
    ['/edu/questions/abc', 'edu'],
    ['/manage/members', 'manage'],
    ['/login', null],
    ['/', null],
    [null, null],
    [undefined, null],
  ])('%s -> %s', (path, area) => {
    expect(shortcutArea(path)).toBe(area);
  });
});

describe('sequencesDisabled', () => {
  it('is on inside a study session, which has its own keys', () => {
    expect(sequencesDisabled('/app/study/session/review')).toBe(true);
    expect(sequencesDisabled('/app/study/session/quiz/abc')).toBe(true);
  });

  it('is off everywhere else', () => {
    expect(sequencesDisabled('/app/study/learn')).toBe(false);
    expect(sequencesDisabled('/edu')).toBe(false);
    expect(sequencesDisabled(null)).toBe(false);
  });
});

describe('NAV_SHORTCUTS', () => {
  const areas = Object.keys(NAV_SHORTCUTS).filter(isShortcutArea);
  const pagesRoot = join(process.cwd(), 'apps/web/src/app/(frontend)');

  it.each(areas)('%s: every sequence is "g" and one letter, and none repeats', (area) => {
    const sequences = NAV_SHORTCUTS[area].map((s) => s.sequence);
    for (const sequence of sequences) expect(sequence).toMatch(/^g [a-z]$/);
    expect(new Set(sequences).size).toBe(sequences.length);
  });

  it.each(areas)('%s: every target is a page that exists', (area) => {
    for (const { href } of NAV_SHORTCUTS[area]) {
      const page = join(pagesRoot, href, 'page.tsx');
      expect(existsSync(page), `${href} has no page.tsx`).toBe(true);
    }
  });

  it.each(areas)('%s: every target stays inside its own area', (area) => {
    for (const { href } of NAV_SHORTCUTS[area]) expect(href.startsWith(`/${area}`)).toBe(true);
  });

  it.each(['pl', 'en'])('%s: the dialog has a label for every shortcut', (locale) => {
    const labels = navLabels(readMessages(locale));
    for (const area of areas) {
      for (const { labelKey } of NAV_SHORTCUTS[area]) {
        expect(labels[labelKey], `${locale}: Shortcuts.nav.${labelKey}`).toBeTruthy();
      }
    }
  });
});

describe('the shortcuts follow the nav visibility (#1932)', () => {
  it('omits the assignments chord in the personal space and never fires it', () => {
    const personal = visibleShortcuts(NAV_SHORTCUTS.app, shortcutGates('personal'));
    expect(personal.map((s) => s.sequence)).not.toContain('g a');

    const matcher = createSequenceMatcher(personal);
    expect(matcher.press('g')).toBeNull();
    expect(matcher.press('a')).toBeNull();
  });

  it('keeps the assignments chord for a member and navigates', () => {
    const shared = visibleShortcuts(NAV_SHORTCUTS.app, shortcutGates('shared'));
    expect(shared.map((s) => s.sequence)).toContain('g a');

    const matcher = createSequenceMatcher(shared);
    expect(matcher.press('g')).toBeNull();
    expect(matcher.press('a')).toBe('/app/assignments');
  });

  it('drops a target outside every area in both spaces', () => {
    // `/billing` is no dashboard area, so no entry can cover it in any space. The
    // in-area chord stays, so the filter cannot pass by returning an empty list.
    const shortcuts = [
      { sequence: 'g b', href: '/billing', labelKey: 'billing' },
      { sequence: 'g d', href: '/app/flashcards', labelKey: 'flashcards' },
    ];
    for (const space of ['personal', 'shared'] as const) {
      expect(visibleShortcuts(shortcuts, shortcutGates(space)).map((s) => s.href)).toEqual([
        '/app/flashcards',
      ]);
    }
  });

  it('keeps a target that no manifest entry hides', () => {
    // `/edu/statistics` has no entry of its own; the area root covers it, so the
    // longest-prefix rule must not drop it.
    expect(
      visibleShortcuts(NAV_SHORTCUTS.edu, shortcutGates('shared')).map((s) => s.sequence),
    ).toContain('g t');
  });

  it('the shell passes the space and the dialog reads the filtered list', () => {
    expect(read('apps/web/src/components/layout/AppShell.tsx')).toContain(
      '<GlobalShortcuts space={space} />',
    );
    expect(read('apps/web/src/components/layout/global-shortcuts.tsx')).toContain(
      'visibleShortcuts(areaShortcuts, { permission, entitlement, space })',
    );
  });
});

describe('isIgnorableKeyEvent (#665 review)', () => {
  it('ignores auto-repeat, so holding g never reads as g g', () => {
    expect(isIgnorableKeyEvent({ key: 'g', repeat: true })).toBe(true);
  });

  it('ignores IME composition in both forms browsers report it', () => {
    expect(isIgnorableKeyEvent({ key: 'g', isComposing: true })).toBe(true);
    expect(isIgnorableKeyEvent({ key: 'Process' })).toBe(true);
  });

  it('ignores modifier chords', () => {
    expect(isIgnorableKeyEvent({ key: 'g', ctrlKey: true })).toBe(true);
    expect(isIgnorableKeyEvent({ key: 'g', metaKey: true })).toBe(true);
    expect(isIgnorableKeyEvent({ key: 'g', altKey: true })).toBe(true);
  });

  it('lets a plain key through', () => {
    expect(isIgnorableKeyEvent({ key: 'g' })).toBe(false);
  });
});

// The unit environment has no DOM: a stand-in root answers the selector the way a page would.
const rootWith = (matches: string[]) =>
  rootStub({
    querySelector: (selector: string) =>
      matches.some((m) => selector.includes(m)) ? elementStub({}) : null,
  });

describe('overlayOpen', () => {
  it('asks for an open dialog, alert dialog or menu', () => {
    const asked: string[] = [];
    const root = rootStub({
      querySelector: (selector: string) => {
        asked.push(selector);
        return null;
      },
    });

    expect(overlayOpen(root)).toBe(false);
    for (const role of ['dialog', 'alertdialog', 'menu', 'listbox']) {
      expect(asked[0]).toContain(`[role="${role}"][data-state="open"]`);
    }
  });

  it('is true when such a layer exists, false otherwise', () => {
    expect(overlayOpen(rootWith(['dialog']))).toBe(true);
    expect(overlayOpen(rootWith([]))).toBe(false);
  });
});

describe('modifier labels per platform', () => {
  it('detects Apple platforms', () => {
    expect(isApplePlatform({ platform: 'MacIntel' })).toBe(true);
    expect(isApplePlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)' })).toBe(true);
    expect(isApplePlatform({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' })).toBe(
      false,
    );
    expect(isApplePlatform(undefined)).toBe(false);
  });

  it('shows ⌘ and ⌥ on Apple platforms, Ctrl and Alt elsewhere', () => {
    expect(modifierLabels(true)).toEqual({ ctrl: '⌘', alt: '⌥' });
    expect(modifierLabels(false)).toEqual({ ctrl: 'Ctrl', alt: 'Alt' });
  });
});

describe('where the guards are wired (#665 QA)', () => {
  it('the study session ignores its keys while a layer is open', () => {
    const session = read('apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx');
    expect(session).toContain('if (overlayOpen()) return;');

    // The guard must stay above everything that reacts to a key: moving it below the Space flip or
    // the 1-4 ratings would silently write a review behind an open dialog.
    const guard = session.indexOf('if (overlayOpen()) return;');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(session.indexOf('setFlipped((prev) => !prev)'));
    expect(guard).toBeLessThan(session.indexOf("case '1'"));
  });

  it('the study session leaves Space to a focused button (#674 review)', () => {
    const session = read('apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx');
    // The header's shortcuts button is focusable: pressing Space on it must activate the button,
    // not flip the card behind it.
    expect(session).toContain("tag === 'BUTTON'");
    expect(session).toContain("getAttribute('role') === 'button'");
    // Only Space is given up; `p` and `1`-`4` keep working while a button has focus.
    expect(session).toContain("onButton && (e.key === ' ' || e.code === 'Space')");

    // The exclusion sits after `overlayOpen()` and before anything reacts to the key (the only
    // preventDefault in the handler is the Space flip).
    const guard = session.indexOf('onButton && (e.key');
    expect(guard).toBeGreaterThan(session.indexOf('if (overlayOpen()) return;'));
    expect(guard).toBeLessThan(session.indexOf('e.preventDefault()'));
    expect(guard).toBeLessThan(session.indexOf('setFlipped((prev) => !prev)'));
    expect(guard).toBeLessThan(session.indexOf("case '1'"));
  });

  it('the global handler drops repeats and resets the pending prefix on route, blur, pointer and hide', () => {
    const global = read('apps/web/src/components/layout/global-shortcuts.tsx');
    // A long press cancels the pending prefix instead of leaving it armed.
    expect(global).toContain('if (e.repeat) {');
    const repeat = global.indexOf('if (e.repeat) {');
    expect(global.indexOf('matcher.reset();', repeat)).toBeGreaterThan(repeat);
    expect(global).toContain('isIgnorableKeyEvent(e)');
    expect(global).toContain("window.addEventListener('blur', reset)");
    expect(global).toContain("document.addEventListener('visibilitychange'");
    expect(global).toMatch(/\[matcher, pathname, open\]/);
  });

  it('the global handler resets the pending prefix on pointer input (PR #674 review)', () => {
    const global = read('apps/web/src/components/layout/global-shortcuts.tsx');
    expect(global).toContain("window.addEventListener('pointerdown', reset)");
    expect(global).toContain("window.removeEventListener('pointerdown', reset)");
    // Same handler as `blur`, not a second ad-hoc one.
    expect(global.match(/const reset = \(\) => matcher\.reset\(\);/g)).toHaveLength(1);
  });

  it('the dialog only advertises shortcuts that are live on the page', () => {
    const global = read('apps/web/src/components/layout/global-shortcuts.tsx');
    // "Go to" chords do nothing inside a study session, so the group is hidden there.
    expect(global).toContain('{area && !navDisabled && (');
    // 1-4 is one keycap, not a chord rendered with a "/" separator.
    expect(global).toContain("keys={['1–4']}");
  });

  it('an ignored ? clears the prefix and the session panel counts as a layer', () => {
    const global = read('apps/web/src/components/layout/global-shortcuts.tsx');
    const question = global.indexOf("if (e.key === '?')");
    const ignored = global.indexOf('if (overlayOpen() && !open) {', question);
    expect(ignored).toBeGreaterThan(question);
    expect(global.indexOf('matcher.reset();', ignored)).toBeGreaterThan(ignored);

    // overlayOpen() matches role + data-state; the shortcuts panel must opt in.
    const panel = read('apps/web/src/components/shared/keyboard-shortcuts-panel.tsx');
    expect(panel).toContain('role="dialog"');
    expect(panel).toContain("t('shortcuts_panel_label')");
    expect(panel).not.toContain('aria-label="Keyboard shortcuts"');

    // The card keeps focus behind the panel, so its own click handler must honor the layer too.
    const session = read('apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx');
    const cardLabel = session.indexOf("ariaLabel={t('flashcard_aria')}");
    const flip = session.lastIndexOf('onFlip={() => {', cardLabel);
    expect(flip).toBeGreaterThan(-1);
    const layerGuard = session.indexOf('if (overlayOpen()) return;', flip);
    expect(layerGuard).toBeGreaterThan(flip);
    expect(layerGuard).toBeLessThan(cardLabel);
  });

  it.each(['pl', 'en'])('%s: translate the session shortcuts panel label', (locale) => {
    expect(
      messageValue(readMessages(locale), 'AppFlashcardSessionPage', 'shortcuts_panel_label'),
    ).toBeTruthy();
  });
});

const flashcard = () => read('apps/web/src/components/flashcards/flashcard-flip.tsx');

describe('the flashcard is keyboard operable (#674 review)', () => {
  it('is a focusable group, not a button: its faces contain markdown links', () => {
    const card = flashcard();
    expect(card).toContain('tabIndex={0}');
    expect(card).toContain('<fieldset');
    // A button role would make every link inside the faces presentational.
    expect(card).not.toContain('role="button"');
    expect(card).toContain('aria-keyshortcuts="Enter Space"');
  });

  it('flips on Enter and Space for the card itself only, and consumes the key', () => {
    const card = flashcard();
    // A focused link keeps its own Enter: the wrapper only handles keys that landed on itself.
    expect(card).toContain('if (e.target !== e.currentTarget) return;');
    expect(card).toContain("e.key !== 'Enter'");
    expect(card).toContain("e.code !== 'Space'");
    expect(card).toContain('e.stopPropagation();');
    expect(card.indexOf('e.stopPropagation();')).toBeLessThan(card.indexOf('onClick?.();'));
  });

  it('holding the key does not flip the card over and over', () => {
    const card = flashcard();
    // Auto-repeat is consumed (preventDefault + stopPropagation) before it can reach any handler.
    expect(card).toContain('if (e.repeat) {');
    expect(card.indexOf('if (e.repeat) {')).toBeLessThan(card.indexOf('onClick?.();'));
    expect(card.match(/e\.stopPropagation\(\);/g)).toHaveLength(2);
  });

  it('the session names the card and cannot flip it twice for one key', () => {
    const session = read('apps/web/src/app/(frontend)/app/study/session/[type]/session-client.tsx');
    expect(session).toContain("ariaLabel={t('flashcard_aria')}");

    // `defaultPrevented` sits above the overlay and focus guards: a key the card already consumed
    // can never flip it back, whatever the propagation order turns out to be.
    const handled = session.indexOf('if (e.defaultPrevented) return;');
    expect(handled).toBeGreaterThan(-1);
    expect(handled).toBeLessThan(session.indexOf('if (overlayOpen()) return;'));
    expect(handled).toBeLessThan(session.indexOf('e.preventDefault()'));
    expect(handled).toBeLessThan(session.indexOf('setFlipped((prev) => !prev)'));
  });

  it.each(['pl', 'en'])('%s: translate the card label', (locale) => {
    expect(
      messageValue(readMessages(locale), 'AppFlashcardSessionPage', 'flashcard_aria'),
    ).toBeTruthy();
  });

  it('the global handler never arms a sequence on an already-handled key', () => {
    const global = read('apps/web/src/components/layout/global-shortcuts.tsx');
    const handled = global.indexOf('if (e.defaultPrevented) {');
    expect(handled).toBeGreaterThan(-1);
    // A consumed key also clears a prefix instead of leaving it armed for the next letter.
    expect(global.indexOf('matcher.reset();', handled)).toBeGreaterThan(handled);
    expect(handled).toBeLessThan(global.indexOf("if (e.key === '?')"));
    expect(handled).toBeLessThan(global.indexOf('matcher.press(e.key)'));
  });
});

describe('deckIdFromPath', () => {
  it('deckIdFromPath names a deck page and nothing else', () => {
    expect(deckIdFromPath('/app/flashcards/abc')).toBe('abc');
    expect(deckIdFromPath('/edu/flashcards/abc')).toBe('abc');
    expect(deckIdFromPath('/edu/flashcards/stats')).toBeNull();
    expect(deckIdFromPath('/edu/flashcards/stats/difficulty/x')).toBeNull();
    expect(deckIdFromPath('/app/flashcards')).toBeNull();
    expect(deckIdFromPath('/app/flashcards/abc/edit')).toBeNull();
    expect(deckIdFromPath('/manage/flashcards/abc')).toBeNull();
    expect(deckIdFromPath(null)).toBeNull();
  });
});

describe('isStudySessionPath', () => {
  it('isStudySessionPath names the session and nothing else', () => {
    expect(isStudySessionPath('/app/study/session/new')).toBe(true);
    expect(isStudySessionPath('/app/study/session/review')).toBe(true);
    expect(isStudySessionPath('/app/study/session/cram')).toBe(true);
    // The quiz runner shares the prefix but has none of the session keys.
    expect(isStudySessionPath('/app/study/session/quiz/abc')).toBe(false);
    expect(isStudySessionPath('/app/study/session/quiz/abc/review')).toBe(false);
    expect(isStudySessionPath('/app/study/session/unknown')).toBe(false);
    expect(isStudySessionPath('/app/study/session')).toBe(false);
    expect(isStudySessionPath('/app/study/learn')).toBe(false);
    expect(isStudySessionPath('/edu')).toBe(false);
    expect(isStudySessionPath(null)).toBe(false);
  });
});

const globalShortcuts = () => read('apps/web/src/components/layout/global-shortcuts.tsx');
const userMenu = () => read('apps/web/src/components/layout/user-menu.tsx');
const userMenuItems = () => read('apps/web/src/components/layout/user-menu-content.tsx');

describe('the ? dialog lists every dashboard shortcut (#665)', () => {
  it('the dialog takes the sidebar chord from the sidebar binding', () => {
    expect(SIDEBAR_KEYBOARD_SHORTCUT).toBe('b');
    expect(read('packages/ui/src/index.ts')).toContain('SIDEBAR_KEYBOARD_SHORTCUT,');
    // The row must read the binding: a renamed shortcut would leave a hard-coded key lying.
    expect(globalShortcuts()).toContain('SIDEBAR_KEYBOARD_SHORTCUT.toUpperCase()');
  });

  it('the dialog lists Enter next to Space for the flip', () => {
    const dialog = globalShortcuts();
    expect(dialog).toContain("keys={['Space']}");
    expect(dialog).toContain("keys={['Enter']}");
  });

  it('the new-card row reads the deck key and is conditional on a deck page', () => {
    const dialog = globalShortcuts();
    // The row must read the binding the deck screen handles, not a copy of it.
    expect(dialog).toContain('DECK_NEW_CARD_KEY.toUpperCase()');
    expect(dialog).toContain('const deckId = deckIdFromPath(pathname)');
    // On any other page `n` opens nothing, so the row must not appear.
    expect(dialog).toContain('{deckId && <Row');
  });

  it('the session group appears only inside a session', () => {
    const dialog = globalShortcuts();
    // Space, Enter, 1-4 and P act only in the session; the description promises page scoping.
    expect(dialog).toContain('{isStudySessionPath(pathname) && (');
  });

  it.each(['pl', 'en'])(
    '%s: the shortcuts copy names the new rows and claims no partial list',
    (locale) => {
      const messages = readMessages(locale);
      const description = messageValue(messages, 'Shortcuts', 'description');
      expect(description).not.toMatch(/najważniejsze|main ones/);
      expect(messageValue(messages, 'Shortcuts', 'sidebar_toggle')).toBeTruthy();
      expect(messageValue(messages, 'Shortcuts', 'new_card')).toBeTruthy();
      // The flipped card has two keys with different conditions, so two rows and two labels.
      expect(messageValue(messages, 'Shortcuts', 'study_flip')).toBeTruthy();
      expect(messageValue(messages, 'Shortcuts', 'study_flip_enter')).toBeTruthy();
    },
  );
});

describe('the shortcuts entry is discoverable from the user menu (#665)', () => {
  it('the shortcuts entry exists only in the dashboard user menu', () => {
    const items = userMenuItems();
    expect(items).toContain('shortcuts = false');
    expect(items).toContain('{shortcuts && (');
    expect(items).toContain('new Event(OPEN_SHORTCUTS_EVENT)');

    // Two dashboard calls: the desktop dropdown and the mobile drawer. Both must opt in with the
    // bare prop; `shortcuts={false}` would render a dead entry.
    const calls = userMenu().match(/<UserMenuItems[\s\S]*?\/>/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toMatch(/\sshortcuts\s/);

    // The public Navbar and its account panel mount no dialog, so the row would do nothing.
    expect(read('apps/web/src/components/layout/Navbar.tsx')).not.toContain('shortcuts');
    expect(read('apps/web/src/components/layout/navbar/account-panel.tsx')).not.toContain(
      'shortcuts',
    );
  });

  it('the header button and the user menu open the one dialog', () => {
    const dialog = globalShortcuts();
    // A single event constant: the dialog listens for it, both openers dispatch it.
    expect(dialog).toContain('window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpen)');
    expect(dialog).toContain('new Event(OPEN_SHORTCUTS_EVENT)');
    expect(userMenuItems()).toContain('new Event(OPEN_SHORTCUTS_EVENT)');
  });

  it('the user menu skips the close-focus return on both surfaces', () => {
    const menu = userMenu();
    // The handler that runs before the menu closes must set the flag.
    const handlerStart = menu.indexOf('const onOpenLayer = () => {');
    const handlerEnd = menu.indexOf('window.addEventListener(OPEN_SHORTCUTS_EVENT', handlerStart);
    expect(handlerStart).toBeGreaterThan(-1);
    expect(handlerEnd).toBeGreaterThan(handlerStart);
    expect(menu.slice(handlerStart, handlerEnd)).toContain('skipFocusReturn.current = true;');

    // Both the drawer and the dropdown consume it; a stale flag would skip a later focus return.
    expect(menu.match(/if \(!skipFocusReturn\.current\) return;/g) ?? []).toHaveLength(2);
    // A normal open clears it again, so a later close still returns focus.
    expect(menu.match(/if \(next\) skipFocusReturn\.current = false;/g) ?? []).toHaveLength(2);
  });
});

describe('the advertised deck and user-menu keys keep the shared guards (#665 review)', () => {
  it("the deck's n shortcut ignores typing, modifiers and an open layer", () => {
    const deck = read('apps/web/src/components/flashcards/screens/deck-detail-screen.tsx');
    expect(deck).toContain('e.key !== DECK_NEW_CARD_KEY');
    const guard = deck.indexOf(
      'isIgnorableKeyEvent(e) || isTypingTarget(document.activeElement) || overlayOpen()',
    );
    expect(guard).toBeGreaterThan(-1);
    // `?` opens the shortcuts dialog; the row now advertises `n`, so it must not fire behind it.
    expect(guard).toBeLessThan(deck.indexOf('createCardOpen: true'));
  });

  it('Escape leaves the selection to an open dialog', () => {
    const selection = read('apps/web/src/hooks/use-selection.ts');
    // The Esc row promises one of two actions; an open dialog must own the key alone.
    const guard = selection.indexOf("e.key === 'Escape' && !overlayOpen()");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(selection.indexOf('handleClearSelection();'));
  });
});
