'use client';

import { AlertCircle, Loader2 } from 'lucide-react';

const QUIET_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded border border-input px-5 text-[0.9375rem] font-semibold transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
const PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60';

interface SetupFormActionsProps {
  backLabel: string;
  submitLabel: string;
  submitting: boolean;
  disabled?: boolean;
  onBack: () => void;
}

/** The back control and the confirm, in the one position both forms use. */
export function SetupFormActions({
  backLabel,
  submitLabel,
  submitting,
  disabled = false,
  onBack,
}: SetupFormActionsProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <button type="button" onClick={onBack} className={QUIET_BUTTON}>
        {backLabel}
      </button>
      <button type="submit" disabled={submitting || disabled} className={PRIMARY_BUTTON}>
        {submitting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
        {submitLabel}
      </button>
    </div>
  );
}

/** The failure block above the primary; every entered value stays. */
export function SetupFormError({ id, message }: { id?: string; message: string }) {
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-2.5 rounded-lg border border-destructive/45 bg-destructive/5 p-3"
    >
      <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <p className="text-[0.8125rem] font-medium leading-normal">{message}</p>
    </div>
  );
}
