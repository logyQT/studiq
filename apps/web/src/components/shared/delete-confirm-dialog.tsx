'use client';

import { Button, Dialog, DialogContent, DialogFooter } from '@studiq/ui';
import { useTranslations } from 'next-intl';
import { DialogHeading } from '@/components/shared/dialog-heading';

/** The longest object name a heading carries: a role name is short, a question's text is not. */
const SUBJECT_MAX_CHARS = 80;

/**
 * Cuts a long name on a word boundary so the heading stays readable in a phone-width
 * dialog. The row that opened the dialog still shows the full text (#1839).
 */
function truncateSubject(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= SUBJECT_MAX_CHARS) return flat;
  const cut = flat.slice(0, SUBJECT_MAX_CHARS - 1);
  const lastSpace = cut.lastIndexOf(' ');
  // A word longer than the budget has no boundary to cut on: cut it where it falls.
  const head = lastSpace > cut.length / 2 ? cut.slice(0, lastSpace) : cut;
  return `${head.trimEnd()}…`;
}

interface DeleteConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  /**
   * The action phrase, e.g. `Delete role`. Without a `subject` it is the whole heading
   * (`Delete Role?`); with one the heading appends the quoted name.
   */
  title: string;
  /**
   * The object this deletes, named, so a mis-opened row is told apart from the intended
   * one. A long name is cut on a word boundary; the row keeps the full text.
   */
  subject?: string;
  description: string;
  cancelText?: string;
  confirmText?: string;
}

export function DeleteConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  subject,
  description,
  cancelText = 'Cancel',
  confirmText = 'Delete',
}: DeleteConfirmDialogProps) {
  const t = useTranslations('Common');
  // A name that is empty once trimmed names nothing: quote it and the heading reads `Delete role “”`.
  const named = subject?.trim();
  const heading = named
    ? t('delete_named_title', { title, subject: truncateSubject(named) })
    : title;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeading title={heading} description={description} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {cancelText}
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              onConfirm();
              onOpenChange(false);
            }}
          >
            {confirmText}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
