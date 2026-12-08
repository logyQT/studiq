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
import { Copy, FileText } from 'lucide-react';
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
import { apiPost, apiPut } from '@/lib/api';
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

interface QuizMenuSlotsProps {
  renameLabel: string;
  descriptionLabel: string;
  duplicateLabel: string;
  unsavedReason?: string;
  onRename: () => void;
  onDescription: () => void;
  onDuplicate: () => void;
}

/**
 * The item set both quiz surfaces render: rename, description, duplicate. The
 * kit gives them their order, icon size and trigger, so the list row and the
 * builder cannot drift.
 */
export function quizMenuSlots({
  renameLabel,
  descriptionLabel,
  duplicateLabel,
  unsavedReason,
  onRename,
  onDescription,
  onDuplicate,
}: QuizMenuSlotsProps): {
  edit: ActionMenuProps['edit'];
  actions: ReactNode;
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
    ],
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

interface QuizDuplicateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  pending: boolean;
  onConfirm: () => void;
}

/** The confirmation that names the quiz and the action before any copy runs. */
export function QuizDuplicateDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  pending,
  onConfirm,
}: QuizDuplicateDialogProps) {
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
          <Button disabled={pending} onClick={onConfirm}>
            <Copy className="size-4" aria-hidden="true" />
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The quiz row and builder header action menu: rename, edit description and a
 * confirmed duplicate. The list passes its row, the builder passes the live
 * draft fields and receives each saved change, so the editor does not overwrite
 * an unsaved field the dialog did not touch.
 */
export function QuizActionMenu({
  quiz,
  unsaved = false,
  onUpdated,
  align,
  className,
}: {
  quiz: QuizSummary;
  unsaved?: boolean;
  onUpdated?: (change: QuizChange) => void;
  align?: 'start' | 'end';
  className?: string;
}) {
  const t = useTranslations('QuizMenu');
  const tDuplicate = useTranslations('QuizDuplicate');
  const router = useRouter();
  const [renameOpen, setRenameOpen] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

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

  const { edit, actions } = quizMenuSlots({
    renameLabel: t('rename'),
    descriptionLabel: t('description'),
    duplicateLabel: tDuplicate('action'),
    unsavedReason: duplicateUnavailableReason(unsaved, tDuplicate('unsaved')),
    onRename: () => setRenameOpen(true),
    onDescription: () => setDescriptionOpen(true),
    onDuplicate: () => setConfirmOpen(true),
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

      <QuizDuplicateDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={tDuplicate('confirm_title')}
        description={tDuplicate('confirm_desc', { name: quiz.name })}
        confirmLabel={tDuplicate('confirm_action')}
        cancelLabel={t('common_cancel')}
        pending={copy.isPending}
        onConfirm={() => {
          void duplicate();
        }}
      />
    </>
  );
}
