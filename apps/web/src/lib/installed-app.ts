/**
 * Whether this document runs as an installed app — the installed display mode,
 * or iOS Safari's non-standard `navigator.standalone`.
 *
 * Server render and a plain browser visit answer `false`, so resume-on-launch
 * only ever affects an installed launch.
 */
export function isInstalledApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia('(display-mode: standalone)').matches) return true;
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * The installed launch, executed before the first paint.
 *
 * A React effect runs after the marketing page has painted, so the hero flashes
 * on every launch. This runs while the document is still parsing, so the browser
 * never paints `/`. It redirects to the neutral landing, which resolves the area
 * and any resumable route — the same single authority a browser launch uses.
 */
export const INSTALLED_LAUNCH_REDIRECT =
  "(function(){try{if(!(window.matchMedia('(display-mode: standalone)').matches||window.navigator.standalone===true))return;if(window.location.pathname!=='/')return;window.location.replace('/dashboard')}catch(e){}})();";
