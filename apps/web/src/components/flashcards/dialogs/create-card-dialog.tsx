'use client';

import type { Flashcard } from '@studiq/server/models/flashcard.model';
import type { Topic } from '@studiq/server/models/topic.model';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  MultiSelect,
} from '@studiq/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { MarkdownToolbar } from '@/components/flashcards/editor/markdown-toolbar';
import { MarkdownRenderer } from '@/components/shared/markdown-renderer';
import { useDebounce } from '@/hooks/use-debounce';
import { useMarkdownEditor } from '@/hooks/use-markdown-editor';
import { apiPost, apiPut } from '@/lib/api';
import {
  type CardDialogState,
  type CardDialogValues,
  type CardSaveMode,
  cardDialogAfterClose,
  cardDialogAfterFailedSave,
  cardDialogAfterSave,
  cardDialogBaseline,
  cardDialogBeforeSave,
  cardDialogIsDirty,
  cardDialogNotice,
  cardDialogStateForOpen,
  isSaveAndAddAnotherShortcut,
} from '@/lib/card-dialog-state';
import { formatMarkdown } from '@/lib/format-markdown';
import { flashcardKeys } from '@/lib/query-keys';

interface CreateCardDialogProps {
  deckId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  topics: Topic[];
  flashcard?: Flashcard | null;
  onSuccess?: () => void;
}

export function CreateCardDialog({
  deckId,
  open,
  onOpenChange,
  topics,
  flashcard,
  onSuccess,
}: CreateCardDialogProps) {
  const isEdit = !!flashcard;
  const t = useTranslations('AppFlashcardDeckViewPage');
  const editorT = useTranslations('FlashcardEditorComponent');
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<CardDialogState>(() => cardDialogStateForOpen(null));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const noticeRef = useRef<HTMLOutputElement>(null);
  // What a close compares against. An edit starts at the loaded card; a save and add another
  // moves it to the state that save left, so the cleared fields and kept topics lose nothing.
  const baselineRef = useRef<CardDialogValues>(cardDialogBaseline(flashcard));
  // Discard closes the editor too, so the confirm must not put focus back in a field that is going.
  const discardRequested = useRef(false);

  const setFront = useCallback((value: string) => {
    setDraft((prev) => ({ ...prev, front: value }));
  }, []);
  const setBack = useCallback((value: string) => {
    setDraft((prev) => ({ ...prev, back: value }));
  }, []);
  const setTopicIds = useCallback((ids: string[]) => {
    setDraft((prev) => ({ ...prev, topicIds: ids }));
  }, []);

  const {
    setActiveSide,
    uploading,
    wrap,
    insertText,
    formatBothSides,
    handlePickFile,
    handleDragEnter,
    handleDragLeave,
    handleDrop,
    frontRef,
    backRef,
    fileInputRef,
  } = useMarkdownEditor(draft.front, draft.back, setFront, setBack);

  const debouncedFront = useDebounce(draft.front, 300);
  const debouncedBack = useDebounce(draft.back, 300);

  useEffect(() => {
    if (open) {
      setDraft(cardDialogStateForOpen(flashcard));
      baselineRef.current = cardDialogBaseline(flashcard);
      setConfirmOpen(false);
    }
  }, [open, flashcard]);

  const saveFlashcard = useMutation({
    mutationFn: (data: { front: string; back: string; topicIds?: string[] }) =>
      flashcard
        ? apiPut(`/api/v1/flashcards/${flashcard.id}`, data)
        : apiPost('/api/v1/flashcards', { ...data, deckId }),
  });

  const isSaving = saveFlashcard.isPending;

  // One cue per save, on the container so the text node the live region announces is untouched.
  // `theme-switch` uses the same Web Animations call for the behaviour the CSS cannot give:
  // restarting a one-shot animation, and dropping it entirely under reduced motion.
  const { addedCount, lastResult } = draft;
  useEffect(() => {
    const element = noticeRef.current;
    if (!element || lastResult !== 'added') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    element.animate(
      [
        { opacity: 0.4, transform: 'scale(0.96)' },
        { opacity: 1, transform: 'scale(1)' },
      ],
      { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
    );
  }, [addedCount, lastResult]);

  function closeDialog(state: CardDialogState) {
    const after = cardDialogAfterClose(state);
    if (after.refreshDeck) {
      void queryClient.invalidateQueries({ queryKey: ['flashcards', deckId] });
      void queryClient.invalidateQueries({ queryKey: flashcardKeys.decks.all });
      void queryClient.invalidateQueries({ queryKey: flashcardKeys.decks.detail(deckId) });
    }
    setDraft(after.state);
    onOpenChange(false);
  }

  async function persist(mode: CardSaveMode) {
    if (!draft.front.trim() || !draft.back.trim()) {
      toast.error(t('front_back_required'));
      return;
    }
    // An attempt start leaves the footer alone: the last result stands until this one lands, so the
    // live region announces once per result, not once per attempt.
    setDraft(cardDialogBeforeSave);
    try {
      await saveFlashcard.mutateAsync({
        front: formatMarkdown(draft.front),
        back: formatMarkdown(draft.back),
        topicIds: draft.topicIds.length > 0 ? draft.topicIds : undefined,
      });
    } catch {
      // Save and add another has no toast: the footer line is its whole result, so a failure must
      // land there and stay. The regular Save keeps its toast.
      if (mode === 'stay') setDraft(cardDialogAfterFailedSave);
      else toast.error(t('save_failed'));
      return;
    }

    const after = cardDialogAfterSave(draft, mode);

    if (after.close) {
      toast.success(t(isEdit ? 'flashcard_updated' : 'flashcard_created'));
      closeDialog(after.state);
      onSuccess?.();
      return;
    }

    setDraft(after.state);
    baselineRef.current = after.state;
    // The cleared value reaches the textarea after this frame; focusing before it would keep the
    // old value's selection.
    requestAnimationFrame(() => frontRef.current?.focus());
  }

  function handleFieldKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isSaving || isEdit || !isSaveAndAddAnotherShortcut(event.nativeEvent)) return;
    event.preventDefault();
    void persist('stay');
  }

  function requestClose() {
    // A save in flight keeps the close refused: the dialog must stay until the write answers.
    if (isSaving) return;
    if (cardDialogIsDirty(baselineRef.current, draft)) {
      discardRequested.current = false;
      setConfirmOpen(true);
      return;
    }
    closeDialog(draft);
  }

  function discardDraft() {
    discardRequested.current = true;
    setConfirmOpen(false);
    closeDialog(draft);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      onOpenChange(nextOpen);
      return;
    }
    requestClose();
  }

  const topicOptions = topics.map((topic) => ({ label: topic.name, value: topic.id }));
  const notice = cardDialogNotice(draft);

  const editor = (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-6xl sm:max-w-6xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>
            {t(isEdit ? 'edit_card_dialog_title' : 'create_card_dialog_title')}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t(isEdit ? 'edit_card_dialog_desc' : 'create_card_dialog_desc')}
          </DialogDescription>
        </DialogHeader>
        {/* A phone has one column that scrolls as a whole; two columns would be ~180 px and ~120 px (#1705). */}
        <div className="flex-1 min-h-0 grid grid-cols-1 content-start gap-6 overflow-y-auto sm:grid-cols-[1.5fr_1fr] sm:content-stretch sm:overflow-hidden">
          <div
            className="flex flex-col gap-3 pr-1 transition-colors sm:min-h-0 sm:overflow-y-auto"
            onDragOver={(e) => e.preventDefault()}
            onDragEnter={handleDragEnter}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <MarkdownToolbar
              t={editorT}
              uploading={uploading}
              onUploadClick={() => fileInputRef.current?.click()}
              onFormat={formatBothSides}
              wrap={wrap}
              insertText={insertText}
              fileInputRef={fileInputRef}
              onPickFile={handlePickFile}
            />

            <div className="space-y-1 flex-1 min-h-0 flex flex-col">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t('question_label')}
              </span>
              <textarea
                ref={frontRef}
                value={draft.front}
                onChange={(e) => setFront(e.target.value)}
                onFocus={() => setActiveSide('front')}
                onKeyDown={handleFieldKeyDown}
                className="flex-1 min-h-32 w-full resize-none rounded-lg border bg-background p-3 font-mono text-sm outline-none focus:ring-2 focus:ring-ring"
                placeholder={editorT('front_placeholder')}
              />
            </div>

            <div className="space-y-1 flex-1 min-h-0 flex flex-col">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t('answer_label')}
              </span>
              <textarea
                ref={backRef}
                value={draft.back}
                onChange={(e) => setBack(e.target.value)}
                onFocus={() => setActiveSide('back')}
                onKeyDown={handleFieldKeyDown}
                className="flex-1 min-h-32 w-full resize-none rounded-lg border bg-background p-3 font-mono text-sm outline-none focus:ring-2 focus:ring-ring"
                placeholder={editorT('back_placeholder')}
              />
            </div>

            <div className="shrink-0">
              <MultiSelect
                options={topicOptions}
                selected={draft.topicIds}
                onChange={setTopicIds}
                placeholder={t('topics_placeholder')}
              />
            </div>

            {/* One button per row on a phone: the column is narrower than the longest label (#1682). */}
            <div className="flex flex-col items-stretch gap-2 shrink-0 pt-2 border-t sticky bottom-0 bg-background sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">
              {/* The live region stays mounted so each save is announced, not only the first.
                `<output>` carries the status role itself; an explicit `role="status"` fails
                `jsx-a11y/prefer-tag-over-role`. */}
              {!isEdit && (
                <output
                  ref={noticeRef}
                  aria-live="polite"
                  className="mr-auto flex origin-left items-center gap-1.5 text-base font-medium"
                >
                  {notice?.kind === 'added' && (
                    <>
                      <CheckCircle2 aria-hidden className="size-5 shrink-0 text-success" />
                      <span className="text-success">
                        {t('cards_added', { count: notice.count })}
                      </span>
                    </>
                  )}
                  {notice?.kind === 'failed' && (
                    <>
                      <AlertCircle aria-hidden className="size-5 shrink-0 text-destructive" />
                      <span className="text-destructive">{t('save_failed')}</span>
                    </>
                  )}
                </output>
              )}
              <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={isSaving}>
                {t('cancel')}
              </Button>
              {!isEdit && (
                <Button
                  variant="outline"
                  className="h-auto min-h-9 whitespace-normal sm:h-9 sm:whitespace-nowrap"
                  onClick={() => void persist('stay')}
                  disabled={isSaving}
                >
                  {t('save_and_add_another')}
                </Button>
              )}
              <Button onClick={() => void persist('close')} disabled={isSaving}>
                {isSaving ? t('saving') : t(isEdit ? 'update' : 'create')}
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-3 pr-1 sm:min-h-0 sm:overflow-y-auto">
            <div className="space-y-1 flex-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t('question_label')}
              </span>
              <div className="rounded-2xl border bg-card shadow-md p-8 overflow-y-auto min-h-48 flex items-center justify-center text-center text-2xl font-medium">
                {debouncedFront ? (
                  <MarkdownRenderer content={debouncedFront} />
                ) : (
                  <span className="text-muted-foreground">...</span>
                )}
              </div>
            </div>
            <div className="space-y-1 flex-1">
              <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                {t('answer_label')}
              </span>
              <div className="rounded-2xl border bg-card shadow-md p-8 overflow-y-auto min-h-48 flex items-center justify-center text-center text-2xl font-medium">
                {debouncedBack ? (
                  <MarkdownRenderer content={debouncedBack} />
                ) : (
                  <span className="text-muted-foreground">...</span>
                )}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <>
      {editor}

      {/* Sibling of the Dialog, so its focus trap never competes with the editor's. */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            // Radix restores focus to the trigger, and there is none: return it to the editor.
            event.preventDefault();
            if (discardRequested.current) return;
            frontRef.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('unsaved_changes_title')}</AlertDialogTitle>
            <AlertDialogDescription>{t('unsaved_changes_desc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('keep_editing')}</AlertDialogCancel>
            <AlertDialogAction onClick={discardDraft}>{t('discard_changes')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
