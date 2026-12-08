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
  getBoundingClientRect(): { left: number; width: number };
  scrollTo(options: { top: number; behavior: 'smooth' }): void;
  addEventListener(type: 'scroll', listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: 'scroll', listener: () => void): void;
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
