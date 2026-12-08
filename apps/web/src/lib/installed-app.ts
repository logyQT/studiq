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
