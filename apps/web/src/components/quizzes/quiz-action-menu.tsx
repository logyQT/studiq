'use client';

import { copiedQuizName, QUIZ_NAME_MAX_LENGTH } from '@studiq/server/lib/quiz-copy';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Textarea,
} from '@studiq/ui';
import { Copy, FileText, Send, Trash2, type LucideIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  ActionMenu,
  ActionMenuItem,
  ActionMenuUnavailableItem,
  type ActionMenuProps,
} from '@/components/shared/action-menu/action-menu';
import { useApiMutation } from '@/hooks/use-api';
import { apiDelete, apiPost, apiPut } from '@/lib/api';
import { quizKeys } from '@/lib/query-keys';

interface QuizSummary {
  id: string;
  name: string;
  description: string | null;
}

interface CopyResult {
  quiz: { id: string };
  skippedCount: number;
}

interface UpdatedQuiz {
  name: string;
  description: string | null;
}

/** The quiz fields the menu writes; only the keys that changed are sent. */
export interface QuizChange {
  name?: string;
  description?: string;
}

/**
 * The reason Duplicate cannot run, or `undefined` when it can. An unsaved edit
 * would be missing from the copy, so the item stays in the menu, announces
 * `aria-disabled` and explains itself instead of going dead or vanishing.
 */
export function duplicateUnavailableReason(unsaved: boolean, reason: string): string | undefined {
  return unsaved ? reason : undefined;
}

/**
 * The free ad-hoc assignment path: the detail header links to the same route, so
 * the menu opens it with the quiz already chosen and no entitlement check.
 */
export function quizAssignmentHref(quizId: string): string {
  return `/edu/assignments/new?quizId=${quizId}`;
}

interface QuizMenuSlotsProps {
  renameLabel: string;
  descriptionLabel: string;
  duplicateLabel: string;
  assignmentLabel: string;
  deleteLabel: string;
  unsavedReason?: string;
  /**
   * The `quiz.templates` entitlement: the detail page hides its edit and delete
   * controls without it, so this menu withholds the write that would 403. Create
   * assignment stays either way: it uses the free ad-hoc assignment path.
   */
  canDelete: boolean;
  onRename: () => void;
  onDescription: () => void;
  onDuplicate: () => void;
  onAssignment: () => void;
  onDelete: () => void;
}

/**
 * The item set both quiz surfaces render: rename, description, duplicate,
 * create assignment, then delete. The kit gives them their order, icon size and
 * trigger, so the list row and the builder cannot drift.
 */
export function quizMenuSlots({
  renameLabel,
  descriptionLabel,
  duplicateLabel,
  assignmentLabel,
  deleteLabel,
  unsavedReason,
  canDelete,
  onRename,
  onDescription,
  onDuplicate,
  onAssignment,
  onDelete,
}: QuizMenuSlotsProps): {
  edit: ActionMenuProps['edit'];
  actions: ReactNode;
  deleteAction: ActionMenuProps['deleteAction'];
} {
  return {
    edit: { label: renameLabel, onSelect: onRename },
    actions: [
      <ActionMenuItem key="description" icon={FileText} onSelect={onDescription}>
        {descriptionLabel}
      </ActionMenuItem>,
      unsavedReason === undefined ? (
        <ActionMenuItem key="duplicate" icon={Copy} onSelect={onDuplicate}>
          {duplicateLabel}
        </ActionMenuItem>
      ) : (
        <ActionMenuUnavailableItem key="duplicate" icon={Copy} reason={unsavedReason}>
          {duplicateLabel}
        </ActionMenuUnavailableItem>
      ),
      <ActionMenuItem key="assignment" icon={Send} onSelect={onAssignment}>
        {assignmentLabel}
      </ActionMenuItem>,
    ],
    deleteAction: canDelete ? { label: deleteLabel, onSelect: onDelete } : undefined,
  };
}

interface QuizEditFieldDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fieldId: string;
  title: string;
  description: string;
  label: string;
  placeholder: string;
  value: string;
  maxLength?: number;
  required?: boolean;
  multiline?: boolean;
  submitLabel: string;
  cancelLabel: string;
  pending: boolean;
  onSubmit: (value: string) => void;
}

/**
 * One text field in a dialog: the rename and description items share it, so
 * both keep the same validation, pending state and close behaviour.
 */
export function QuizEditFieldDialog({
  open,
  onOpenChange,
  fieldId,
  title,
  description,
  label,
  placeholder,
  value,
  maxLength,
  required = false,
  multiline = false,
  submitLabel,
  cancelLabel,
  pending,
  onSubmit,
}: QuizEditFieldDialogProps) {
  const [draft, setDraft] = useState(value);

  // Reopening seeds from the current row, so a cancelled edit is not carried in.
  useEffect(() => {
    if (open) setDraft(value);
  }, [open, value]);

  const valid = !required || draft.trim().length > 0;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !valid) return;
    onSubmit(draft.trim());
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={fieldId}>{label}</Label>
            {multiline ? (
              <Textarea
                id={fieldId}
                value={draft}
                rows={3}
                maxLength={maxLength}
                placeholder={placeholder}
                onChange={(event) => setDraft(event.target.value)}
              />
            ) : (
              <Input
                id={fieldId}
                value={draft}
                maxLength={maxLength}
                placeholder={placeholder}
                onChange={(event) => setDraft(event.target.value)}
              />
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              {cancelLabel}
            </Button>
            <Button type="submit" disabled={pending || !valid}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The one confirmation shape: copy and delete share it, so neither can bypass
 * the dialog. It names the quiz in the title and the description, and the
 * destructive variant covers the action that cannot be undone.
 */
interface QuizConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: LucideIcon;
  destructive?: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  pending: boolean;
  onConfirm: () => void;
}

export function QuizConfirmDialog({
  open,
  onOpenChange,
  icon: Icon,
  destructive = false,
  title,
  description,
  confirmLabel,
  cancelLabel,
  pending,
  onConfirm,
}: QuizConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'default'}
            disabled={pending}
            onClick={onConfirm}
          >
            <Icon className="size-4" aria-hidden="true" />
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The quiz row and builder header action menu: rename, edit description, a
 * confirmed duplicate, create assignment and a confirmed delete. The list
 * passes its row, the builder passes the live draft fields and receives each
 * saved change, so the editor does not overwrite an unsaved field the dialog
 * did not touch.
 */
export function QuizActionMenu({
  quiz,
  unsaved = false,
  canDelete,
  onUpdated,
  onDeleted,
  align,
  className,
}: {
  quiz: QuizSummary;
  unsaved?: boolean;
  canDelete: boolean;
  onUpdated?: (change: QuizChange) => void;
  /** A delete removes the row the builder shows, so it leaves the page itself. */
  onDeleted?: () => void;
  align?: 'start' | 'end';
  className?: string;
}) {
  const t = useTranslations('QuizMenu');
  const tDuplicate = useTranslations('QuizDuplicate');
  const router = useRouter();
  const [renameOpen, setRenameOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const update = useApiMutation<UpdatedQuiz, QuizChange>({
    mutationFn: (change) => apiPut<UpdatedQuiz>(`/api/v1/teacher/quizzes/${quiz.id}`, change),
    invalidateKeys: [quizKeys.all],
  });

  const copy = useApiMutation<CopyResult, void>({
    mutationFn: () =>
      apiPost<CopyResult>(`/api/v1/teacher/quizzes/${quiz.id}/copy`, {
        name: copiedQuizName(quiz.name, tDuplicate('label')),
      }),
    invalidateKeys: [quizKeys.all],
  });

  const remove = useApiMutation<void, void>({
    mutationFn: () => apiDelete(`/api/v1/teacher/quizzes/${quiz.id}`),
    invalidateKeys: [quizKeys.all],
  });

  const save = async (change: QuizChange, done: string, close: () => void) => {
    try {
      await update.mutateAsync(change);
      onUpdated?.(change);
      close();
      toast.success(done);
    } catch {
      toast.error(t('update_failed'));
    }
  };

  const duplicate = async () => {
    try {
      const { quiz: created, skippedCount } = await copy.mutateAsync();
      setConfirmOpen(false);
      toast.success(tDuplicate('done'));
      if (skippedCount > 0) toast.warning(tDuplicate('skipped', { count: skippedCount }));
      router.push(`/edu/quizzes/${created.id}/edit`);
    } catch {
      toast.error(tDuplicate('failed'));
    }
  };

  const removeQuiz = async () => {
    try {
      await remove.mutateAsync();
      setDeleteOpen(false);
      toast.success(t('deleted'));
      onDeleted?.();
    } catch {
      toast.error(t('delete_failed'));
    }
  };

  const { edit, actions, deleteAction } = quizMenuSlots({
    renameLabel: t('rename'),
    descriptionLabel: t('description'),
    duplicateLabel: tDuplicate('action'),
    assignmentLabel: t('assignment'),
    deleteLabel: t('common_delete'),
    unsavedReason: duplicateUnavailableReason(unsaved, tDuplicate('unsaved')),
    canDelete,
    onRename: () => setRenameOpen(true),
    onDescription: () => setDescriptionOpen(true),
    onDuplicate: () => setConfirmOpen(true),
    // The detail header links to the same free ad-hoc assignment path, so the
    // menu opens it rather than a separate flow.
    onAssignment: () => router.push(quizAssignmentHref(quiz.id)),
    onDelete: () => setDeleteOpen(true),
  });

  return (
    <>
      <ActionMenu
        t={t}
        srLabel={{ k: 'more_actions_for', values: { name: quiz.name } }}
        className={className}
        align={align}
        edit={edit}
        actions={actions}
        deleteAction={deleteAction}
      />

      <QuizEditFieldDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        fieldId="quiz-rename"
        title={t('rename_title')}
        description={t('rename_desc')}
        label={t('name_label')}
        placeholder={t('name_placeholder')}
        value={quiz.name}
        maxLength={QUIZ_NAME_MAX_LENGTH}
        required
        submitLabel={t('common_save')}
        cancelLabel={t('common_cancel')}
        pending={update.isPending}
        onSubmit={(name) => {
          void save({ name }, t('renamed'), () => setRenameOpen(false));
        }}
      />

      <QuizEditFieldDialog
        open={descriptionOpen}
        onOpenChange={setDescriptionOpen}
        fieldId="quiz-description"
        title={t('description_title')}
        description={t('description_desc')}
        label={t('description_label')}
        placeholder={t('description_placeholder')}
        value={quiz.description ?? ''}
        maxLength={2000}
        multiline
        submitLabel={t('common_save')}
        cancelLabel={t('common_cancel')}
        pending={update.isPending}
        onSubmit={(description) => {
          void save({ description }, t('description_saved'), () => setDescriptionOpen(false));
        }}
      />

      <QuizConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        icon={Copy}
        title={tDuplicate('confirm_title')}
        description={tDuplicate('confirm_desc', { name: quiz.name })}
        confirmLabel={tDuplicate('confirm_action')}
        cancelLabel={t('common_cancel')}
        pending={copy.isPending}
        onConfirm={() => {
          void duplicate();
        }}
      />

      <QuizConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        icon={Trash2}
        destructive
        title={t('delete_title')}
        description={t('delete_desc', { name: quiz.name })}
        confirmLabel={t('common_delete')}
        cancelLabel={t('common_cancel')}
        pending={remove.isPending}
        onConfirm={() => {
          void removeQuiz();
        }}
      />
    </>
  );
}
