import { timeUntil } from '@/lib/datetime';

/** How often the scheduled-assignment countdown refreshes. */
export const COUNTDOWN_TICK_MS = 1000;

/**
 * Starts a wall-clock countdown to `startTime`. The callback receives the
 * formatted remainder immediately, then on every tick, and on focus or when
 * the tab becomes visible again. Returns the cleanup that stops all of it.
 */
export function startCountdown(startTime: string, onUpdate: (text: string) => void): () => void {
  const update = () => onUpdate(timeUntil(startTime));

  update();
  const interval = setInterval(update, COUNTDOWN_TICK_MS);

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') update();
  };
  const onFocus = () => update();

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onFocus);

  return () => {
    clearInterval(interval);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onFocus);
  };
}
