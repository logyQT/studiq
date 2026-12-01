'use client';

import type { Question, StudyReveal } from '@studiq/server/models/question.model';
import { Button, Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@studiq/ui';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { apiPost } from '@/lib/api';

interface QuestionStudySheetProps {
  question: Question | null;
  onClose: () => void;
}

/** The sheet reads in presentation order; the payload keeps the stored `order_index`. */
function orderedOptions(question: Question) {
  return question.question_answers.toSorted((a, b) => a.order_index - b.order_index);
}

/**
 * The study sheet (#1175): read the item without starting an attempt, then reveal its explanation
 * or model answer, and — as a separate step — the correct option(s). The server records the
 * exposure event on the first reveal; the sheet never scores anything.
 */
export function QuestionStudySheet({ question, onClose }: QuestionStudySheetProps) {
  const t = useTranslations('QuestionStudy');
  const [reveal, setReveal] = useState<StudyReveal | null>(null);
  const [keyShown, setKeyShown] = useState(false);
  const [pending, setPending] = useState(false);

  // A different item starts from nothing revealed, and closing drops the previous render.
  useEffect(() => {
    setReveal(null);
    setKeyShown(false);
    setPending(false);
  }, [question?.id]);

  async function requestReveal(includeKey: boolean) {
    if (!question) return;
    setPending(true);
    try {
      const result = await apiPost<StudyReveal>(`/api/v1/questions/${question.id}/reveal`, {
        includeKey,
      });
      setReveal(result);
      if (includeKey) setKeyShown(true);
    } catch {
      toast.error(t('reveal_failed'));
    } finally {
      setPending(false);
    }
  }

  const options = question ? orderedOptions(question) : [];
  const correct = new Set(reveal?.correctOptionIds ?? []);
  const hasArtefact = !!reveal && (!!reveal.explanation || !!reveal.modelAnswer);
  // Only a choice item has a key to check; an open item's answer is its model answer.
  const canCheckKey = !!reveal && reveal.type !== 'open';

  return (
    <Sheet
      open={question !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t('study_title')}</SheetTitle>
          <SheetDescription>{t('study_description')}</SheetDescription>
        </SheetHeader>
        {question && (
          <div className="space-y-4 px-4 pb-6">
            <p className="whitespace-pre-wrap font-medium">{question.content}</p>
            <ol className="space-y-2">
              {options.map((option, index) => {
                const isCorrect = correct.has(option.id);
                return (
                  <li
                    key={option.id}
                    className="flex items-start gap-2 rounded-md border px-3 py-2"
                  >
                    <span aria-hidden="true" className="font-semibold text-muted-foreground">
                      {String.fromCharCode(65 + index)}.
                    </span>
                    <span className="flex-1 whitespace-pre-wrap">{option.content}</span>
                    {isCorrect && (
                      <span className="flex items-center gap-1 text-sm font-medium text-primary">
                        <Check aria-hidden="true" className="h-4 w-4" />
                        {t('correct_answer')}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
            {reveal === null ? (
              <Button disabled={pending} onClick={() => void requestReveal(false)}>
                {t('show_explanation')}
              </Button>
            ) : (
              <div className="space-y-3">
                {reveal.explanation ? (
                  <section className="space-y-1">
                    <h3 className="text-sm font-semibold">{t('explanation')}</h3>
                    <p className="whitespace-pre-wrap text-sm">{reveal.explanation}</p>
                  </section>
                ) : reveal.modelAnswer ? (
                  <section className="space-y-1">
                    <h3 className="text-sm font-semibold">{t('model_answer')}</h3>
                    <p className="whitespace-pre-wrap text-sm">{reveal.modelAnswer}</p>
                  </section>
                ) : null}
                {!hasArtefact && correct.size === 0 && (
                  <p className="text-sm text-muted-foreground">{t('no_explanation')}</p>
                )}
                {canCheckKey && !keyShown && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => void requestReveal(true)}
                  >
                    {t('show_answer')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
