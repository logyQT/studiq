'use client';

import { Button, DialogFooter } from '@studiq/ui';

interface ContentFormFooterProps {
  cancelLabel: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: () => void;
  /** A group-visible item with no group, or another state the server would refuse. */
  submitDisabled?: boolean;
  cancelDisabled?: boolean;
}

/** Cancel and save, in the one order every content form shows them. */
export function ContentFormFooter({
  cancelLabel,
  submitLabel,
  onCancel,
  onSubmit,
  submitDisabled,
  cancelDisabled,
}: ContentFormFooterProps) {
  return (
    <DialogFooter className="shrink-0">
      <Button variant="outline" disabled={cancelDisabled} onClick={onCancel}>
        {cancelLabel}
      </Button>
      <Button disabled={submitDisabled} onClick={onSubmit}>
        {submitLabel}
      </Button>
    </DialogFooter>
  );
}
