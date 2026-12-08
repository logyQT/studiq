import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  BACK_TO_TOP_THRESHOLD,
  observeBackToTop,
  resolveScrollContainer,
  type ScrollContainer,
} from '@/lib/scroll-container';

// #1840: deck detail bound `document.querySelector('main')`. `SidebarInset`
// renders a `<main>` too and comes first in tree order, so the listener sat on a
// wrapper whose `scrollHeight` equals its `clientHeight`, and the bar never
// appeared. These tests pin the deliberate resolution and the listener the
// resolver feeds; the shipped screen is pinned by the source contract at the end.

interface FakeNode extends ScrollContainer {
  tagName: string;
  attributes: Record<string, string>;
  emitScroll(): void;
  listenerCount(): number;
}

function matches(node: FakeNode, selector: string): boolean {
  if (selector.startsWith('[')) {
    return selector.slice(1, -1) in node.attributes;
  }
  return node.tagName.toLowerCase() === selector;
}

function fakeNode(tagName: string, attributes: Record<string, string> = {}): FakeNode {
  const listeners = new Set<() => void>();
  return {
    tagName,
    attributes,
    scrollTop: 0,
    getBoundingClientRect: () => ({ left: 0, width: 0 }),
    scrollTo: vi.fn(),
    addEventListener: (_type, listener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      listeners.delete(listener);
    },
    emitScroll: () => {
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

/** Tree-order selection, like a real document: the first match wins. */
function fakeDocument(nodes: FakeNode[]) {
  return {
    querySelector: (selector: string) => nodes.find((node) => matches(node, selector)) ?? null,
  };
}

describe('resolveScrollContainer', () => {
  it('resolves the shell scrollport, not the first <main> in the document', () => {
    const insetWrapper = fakeNode('MAIN', { 'data-slot': 'sidebar-inset' });
    const scrollport = fakeNode('MAIN', { 'data-scroll-container': '' });
    const root = fakeDocument([insetWrapper, scrollport]);

    expect(root.querySelector('main')).toBe(insetWrapper);
    expect(resolveScrollContainer(root)).toBe(scrollport);
  });
});

describe('observeBackToTop', () => {
  it('reports the threshold crossing of the element it is bound to', () => {
    const el = fakeNode('MAIN');
    const seen: boolean[] = [];

    const stop = observeBackToTop(el, (visible) => seen.push(visible));
    expect(el.listenerCount()).toBe(1);
    expect(seen).toEqual([false]);

    el.scrollTop = BACK_TO_TOP_THRESHOLD;
    el.emitScroll();
    expect(seen.at(-1)).toBe(false);

    el.scrollTop = BACK_TO_TOP_THRESHOLD + 1;
    el.emitScroll();
    expect(seen.at(-1)).toBe(true);

    el.scrollTop = 0;
    el.emitScroll();
    expect(seen.at(-1)).toBe(false);

    stop();
    expect(el.listenerCount()).toBe(0);
  });

  it('reports a restored scroll position before any scroll event', () => {
    const el = fakeNode('MAIN');
    el.scrollTop = 900;
    const seen: boolean[] = [];

    observeBackToTop(el, (visible) => seen.push(visible));

    expect(seen).toEqual([true]);
  });
});

describe('deck detail wiring', () => {
  const screen = readFileSync(
    'apps/web/src/components/flashcards/screens/deck-detail-screen.tsx',
    'utf8',
  );

  it('does not bind the bar to the first <main>', () => {
    expect(screen).not.toContain("querySelector('main')");
    expect(screen).toContain('resolveScrollContainer()');
  });

  it('scrolls the element the listener observed', () => {
    // One ref is written by the effect that observes, and read by the button.
    expect(screen).toContain('scrollContainerRef.current = el');
    expect(screen).toContain(
      "scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })",
    );
  });

  it('publishes the mark from the shell that owns the scrollport', () => {
    const shell = readFileSync('apps/web/src/components/layout/AppShell.tsx', 'utf8');
    expect(shell).toContain('data-scroll-container');
  });
});
