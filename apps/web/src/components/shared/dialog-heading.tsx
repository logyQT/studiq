import { DialogDescription, DialogHeader, DialogTitle } from '@studiq/ui';

/**
 * The header of a confirmation dialog: its name and what it will do. Both the
 * destructive confirm and the billing confirm render the same header, and
 * `DialogTitle`/`DialogDescription` are what wire the dialog's accessible name
 * and description, so the pairing lives in one place.
 */
export function DialogHeading({ title, description }: { title: string; description: string }) {
  return (
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
    </DialogHeader>
  );
}
