/**
 * The dashboard shell's scrollport.
 *
 * `SidebarInset` renders a `<main>` too, and it comes first in tree order, so
 * `document.querySelector('main')` returns a wrapper whose `scrollHeight` never
 * exceeds its `clientHeight`: a listener bound to it never fires. The shell marks
 * the element that really scrolls, and every reader resolves that mark instead of
 * walking by position or by tag name.
 */
const SCROLL_CONTAINER_SELECTOR = '[data-scroll-container]';

/**
 * Depth at which the bar earns its space. Below it the deck header is still on
 * screen, and the bar would cover the toolbar it sits under.
 */
export const BACK_TO_TOP_THRESHOLD = 400;

/**
 * The members this module reads from the scrollport. Narrow on purpose: an
 * `Element` satisfies it, and a test can stand in for one without a DOM.
 */
export interface ScrollContainer {
  scrollTop: number;
  getBoundingClientRect(): BarGeometry;
  scrollTo(options: { top: number; behavior: 'smooth' }): void;
  addEventListener(type: 'scroll', listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: 'scroll', listener: () => void): void;
}

/** The box the fixed bottom-bar stack must cover: the scrollport's offset and width. */
export interface BarGeometry {
  left: number;
  width: number;
}

interface BoxObserver {
  observe(target: ScrollContainer): void;
  disconnect(): void;
}

type BoxObserverFactory = (notify: () => void) => BoxObserver | null;

const createResizeObserver: BoxObserverFactory = (notify) =>
  typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(notify);

export interface BarGeometryObserver {
  /** Re-reads the box and reports it. Wire it to `window.resize` as the fallback. */
  measure: () => void;
  /** Disconnects the observer. The caller still owns the window listener. */
  stop: () => void;
}

export function resolveScrollContainer(
  root: { querySelector(selector: string): ScrollContainer | null } = document,
): ScrollContainer | null {
  return root.querySelector(SCROLL_CONTAINER_SELECTOR);
}

/**
 * Reports whether the given element sits past the threshold, now and on every
 * scroll. Returns the cleanup, so the caller owns the listener's lifetime. The
 * first report covers a restored scroll position: a back navigation keeps the
 * depth, and the bar must match it without a scroll.
 */
export function observeBackToTop(
  el: Pick<ScrollContainer, 'scrollTop' | 'addEventListener' | 'removeEventListener'>,
  onChange: (visible: boolean) => void,
  threshold = BACK_TO_TOP_THRESHOLD,
): () => void {
  const onScroll = () => {
    onChange(el.scrollTop > threshold);
  };
  el.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  return () => {
    el.removeEventListener('scroll', onScroll);
  };
}

/**
 * Re-measures the bar's box on every change of the scrollport's own size.
 *
 * The stack is `fixed`, so it must carry the scrollport's offset and width. That
 * box changes with no scroll and no window event when the layout moves it: a
 * resize across `md` swaps the sidebar for a drawer (window width changed, but
 * the scrollport's box moved on its own), and collapsing the sidebar moves it
 * too. A `ResizeObserver` on the element catches both.
 */
export function observeBarGeometry(
  el: ScrollContainer,
  onChange: (geometry: BarGeometry) => void,
  createObserver: BoxObserverFactory = createResizeObserver,
): BarGeometryObserver {
  const measure = () => {
    const { left, width } = el.getBoundingClientRect();
    onChange({ left, width });
  };

  measure();
  const observer = createObserver(measure);
  observer?.observe(el);

  return {
    measure,
    stop: () => observer?.disconnect(),
  };
}
