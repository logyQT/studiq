/** Where a held navigation goes once the caller lets it. */
export type Proceed = () => void;

let activeHold: ((proceed: Proceed) => void) | null = null;

/**
 * A navigation made from code (a menu item, the search, a shortcut) asks here first: no click on
 * a link reports it. It runs at once when no draft is guarded.
 */
export function guardedLeave(proceed: Proceed): void {
  if (activeHold) activeHold(proceed);
  else proceed();
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
  // Older WebKit prompts only for a set `returnValue`.
  event.returnValue = '';
}

/**
 * A full page load for a navigation the caller has already let go, so the browser does not ask
 * a second time.
 */
export function leaveDocument(href: string): void {
  window.removeEventListener('beforeunload', onBeforeUnload);
  window.location.href = href;
}

/**
 * Holds back every way out of a page with a changed draft until the returned function is called.
 * `hold` gets the navigation that was stopped; `push` is the router's, for a clicked link.
 *
 * The Back button is held through the Navigation API, which cancels a history traversal before
 * the router hears of it. A browser without that API lets Back through.
 */
export function armLeaveGuard(
  hold: (proceed: Proceed) => void,
  push: (href: string) => void,
): () => void {
  const history = 'navigation' in window ? window.navigation : null;
  let allowedKey: string | null = null;

  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor =
      event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (url.pathname === window.location.pathname && url.search === window.location.search) return;
    event.preventDefault();
    event.stopPropagation();
    hold(() => push(`${url.pathname}${url.search}${url.hash}`));
  };
  const onNavigate = (event: NavigateEvent) => {
    // A push comes after the router has rendered the next page: too late to stop it here.
    if (event.navigationType !== 'traverse' || !event.cancelable) return;
    const { key } = event.destination;
    if (key === allowedKey) return;
    event.preventDefault();
    hold(() => {
      allowedKey = key;
      history?.traverseTo(key);
    });
  };

  activeHold = hold;
  window.addEventListener('beforeunload', onBeforeUnload);
  document.addEventListener('click', onClick, { capture: true });
  history?.addEventListener('navigate', onNavigate);
  return () => {
    if (activeHold === hold) activeHold = null;
    window.removeEventListener('beforeunload', onBeforeUnload);
    document.removeEventListener('click', onClick, { capture: true });
    history?.removeEventListener('navigate', onNavigate);
  };
}
