'use client';

import { useCallback } from 'react';

/**
 * Moves focus to the newly mounted step heading. A step change swaps the whole
 * body, so without this the browser drops focus to `<body>` and a keyboard or
 * screen-reader user has to find the new screen (round-1 finding: focus lost on
 * the step change).
 *
 * This is a callback ref, not an effect: the action step's heading is unmounted
 * while a form is open and mounts again when the form closes, and an effect
 * would only focus it on the first mount.
 */
export function useFocusOnMount() {
  return useCallback((node: HTMLElement | null) => {
    node?.focus();
  }, []);
}
