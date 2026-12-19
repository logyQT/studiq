import { toast } from 'sonner';

/** Every report of one unsaved state shares this id, so the student sees one toast. */
const TOAST_ID = 'practice-save-failed';

/**
 * Stays until a save succeeds (#1910). The student can close it, and the next
 * failed save shows it again.
 */
export function warnRatingsUnsaved(message: string): void {
  toast.error(message, { id: TOAST_ID, duration: Number.POSITIVE_INFINITY, closeButton: true });
}

/** Nothing waits for a save that failed any more. */
export function clearRatingsUnsaved(): void {
  toast.dismiss(TOAST_ID);
}
