'use client';

import { AlertCircle, Loader2 } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';

const QUIET_BUTTON =
  'inline-flex min-h-11 items-center justify-center rounded border border-input px-5 text-[0.9375rem] font-semibold transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';
const PRIMARY_BUTTON =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded bg-primary px-5 text-[0.9375rem] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60';

interface SetupFormActionsProps {
  backLabel: string;
  submitLabel: string;
  submitting: boolean;
  disabled?: boolean;
  /** Why the confirm cannot run yet; shown on the disabled control (never hidden). */
  disabledReason?: string;
  /** Absent when there is no earlier step, e.g. an untyped invitee's only step. */
  onBack?: () => void;
}

/**
 * The back control and the confirm, in the one position both forms use.
 *
 * A disabled confirm keeps a reason and stays reachable: the trigger is a
 * focusable wrapper around the disabled button, so the tooltip is not a pointer
 * -only affordance (AGENTS.md, disabled versus hidden).
 *
 * Back is absent when the caller has no earlier step: the control could never
 * do anything, and the row stays balanced with a spacer.
 */
export function SetupFormActions({
  backLabel,
  submitLabel,
  submitting,
  disabled = false,
  disabledReason,
  onBack,
}: SetupFormActionsProps) {
  const blocked = submitting || disabled;
  const submitButton = (
    <button type="submit" disabled={blocked} className={PRIMARY_BUTTON}>
      {submitting ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
      {submitLabel}
    </button>
  );
  const blockedButton = (
    <button
      type="submit"
      aria-disabled={true}
      onClick={(event) => {
        event.preventDefault();
      }}
      className={`${PRIMARY_BUTTON} cursor-not-allowed opacity-60`}
    >
      {submitLabel}
    </button>
  );

  return (
    <div className="flex items-center justify-between gap-3">
      {onBack ? (
        <button type="button" onClick={onBack} className={QUIET_BUTTON}>
          {backLabel}
        </button>
      ) : (
        <span />
      )}
      {disabled && disabledReason ? (
        <Tooltip>
          <TooltipTrigger asChild>{blockedButton}</TooltipTrigger>
          <TooltipContent>{disabledReason}</TooltipContent>
        </Tooltip>
      ) : (
        submitButton
      )}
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
