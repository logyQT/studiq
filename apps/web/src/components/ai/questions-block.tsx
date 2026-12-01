'use client';

import {
  Badge,
  Button,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, HelpCircle, Loader2, Trash2 } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { QuestionsPractice } from '@/components/ai/questions-practice';
import { useApiQuery } from '@/hooks/use-api';
import { usePermission } from '@/hooks/use-permission';
import { apiPost } from '@/lib/api';
import { type GeneratedQuestions, toImportBody } from '@/lib/ai-questions';
import { questionKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';

type View = 'collapsed' | 'review' | 'practice';

interface QuestionsBlockProps {
  generated: GeneratedQuestions;
}

/**
 * Study questions the assistant wrote (`generate_questions`), shown for review. Nothing is saved
 * until the user picks a bank and saves: the import endpoint is the one write path, so its
 * permission checks and plan limits decide, and a user who cannot create questions sees them
 * without a save control.
 */
export function QuestionsBlock({ generated }: QuestionsBlockProps) {
  const t = useTranslations('AiChatPage');
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const permission = usePermission();
  const canSave = permission('question.create');
  const basePath = pathname.startsWith('/edu') ? '/edu' : '/app';

  const [view, setView] = useState<View>('collapsed');
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [bankId, setBankId] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ count: number; bankId: string } | null>(null);

  const { data: banksData } = useApiQuery<{ items: { id: string; name: string }[] }>({
    queryKey: [...questionKeys.banks.all, 'options'],
    url: '/api/v1/questions/banks',
    enabled: canSave,
  });
  const banks = banksData?.items ?? [];

  const kept = generated.questions.filter((_, index) => !removed.has(index));
  const types = [...new Set(generated.questions.map((question) => question.type))];

  const toggle = (index: number) =>
    setRemoved((previous) => {
      const next = new Set(previous);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const handleSave = async () => {
    if (!bankId || kept.length === 0) return;
    setSaving(true);
    try {
      await apiPost<unknown>(`/api/v1/questions/banks/${bankId}/import`, toImportBody(kept));
      setSaved({ count: kept.length, bankId });
      void queryClient.invalidateQueries({ queryKey: questionKeys.all });
      toast.success(t('questions_saved', { count: kept.length }));
    } catch {
      toast.error(t('questions_save_failed'));
    } finally {
      setSaving(false);
    }
  };

  if (saved) {
    return (
      <div className="w-full space-y-2 rounded-lg border border-green-500/30 bg-green-500/10 p-3">
        <div className="flex items-center gap-2 text-xs text-green-600 dark:text-green-400">
          <Check className="h-4 w-4 shrink-0" />
          <span>{t('questions_saved', { count: saved.count })}</span>
        </div>
        <a
          href={`${basePath}/questions/${saved.bankId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
        >
          {t('questions_open_bank')}
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    );
  }

  return (
    <section
      aria-label={t('questions_title')}
      className="w-full space-y-3 rounded-lg border bg-card p-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground">
          <HelpCircle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t('questions_generated', { count: generated.questions.length })}
            {' · '}
            {types.map((type) => t(`questions_type_${type}`)).join(', ')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {/* Not yet possible (nothing is kept), so the button stays and says why. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="sm"
                variant={view === 'practice' ? 'default' : 'outline'}
                aria-pressed={view === 'practice'}
                aria-disabled={kept.length === 0 || undefined}
                onClick={() => {
                  if (kept.length === 0) return;
                  setView(view === 'practice' ? 'collapsed' : 'practice');
                }}
                className={cn(kept.length === 0 && 'cursor-not-allowed opacity-50')}
              >
                {t('questions_practise')}
              </Button>
            </TooltipTrigger>
            {kept.length === 0 && (
              <TooltipContent>{t('questions_practise_disabled')}</TooltipContent>
            )}
          </Tooltip>
          <Button
            type="button"
            size="sm"
            variant={view === 'review' ? 'default' : 'outline'}
            aria-pressed={view === 'review'}
            onClick={() => setView(view === 'review' ? 'collapsed' : 'review')}
          >
            {t('questions_review')}
          </Button>
        </div>
      </div>
      {generated.dropped > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('questions_dropped', { count: generated.dropped })}
        </p>
      )}

      {view === 'practice' && (
        <QuestionsPractice questions={kept} onBackToReview={() => setView('review')} />
      )}

      {view === 'review' && (
        <ol className="max-h-112 space-y-2 overflow-y-auto">
          {generated.questions.map((question, index) => (
            <li
              key={index}
              className={cn(
                'rounded-lg border bg-background/60 p-2.5 text-xs transition-opacity',
                removed.has(index) && 'opacity-30',
              )}
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                    {t(`questions_type_${question.type}`)}
                  </Badge>
                  <div className="font-medium">{question.content}</div>
                </div>
                <button
                  type="button"
                  onClick={() => toggle(index)}
                  className="rounded-md p-1 text-muted-foreground/60 hover:bg-destructive/10 hover:text-destructive"
                  title={removed.has(index) ? t('questions_keep') : t('questions_discard')}
                  aria-label={removed.has(index) ? t('questions_keep') : t('questions_discard')}
                >
                  {removed.has(index) ? (
                    <Check className="h-3 w-3" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                </button>
              </div>
              {question.answers.length > 0 && (
                <ul className="mt-1.5 space-y-0.5">
                  {question.answers.map((answer, answerIndex) => (
                    <li
                      key={answerIndex}
                      className={cn(
                        'flex items-center gap-1.5',
                        answer.isCorrect ? 'font-medium text-green-600 dark:text-green-400' : '',
                      )}
                    >
                      {answer.isCorrect ? (
                        <Check className="h-3 w-3 shrink-0" />
                      ) : (
                        <span className="w-3" />
                      )}
                      <span>{answer.content}</span>
                      {answer.isCorrect && (
                        <span className="sr-only">{t('questions_correct')}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {(question.modelAnswer || question.explanation) && (
                <p className="mt-1.5 text-muted-foreground">
                  <span className="font-medium">
                    {question.type === 'open'
                      ? t('questions_model_answer')
                      : t('questions_explanation')}
                    {': '}
                  </span>
                  {question.type === 'open' ? question.modelAnswer : question.explanation}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}

      {view !== 'practice' &&
        (canSave ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={bankId} onValueChange={setBankId}>
              <SelectTrigger className="h-8 w-56 text-xs" aria-label={t('questions_bank_label')}>
                <SelectValue placeholder={t('questions_bank_placeholder')} />
              </SelectTrigger>
              <SelectContent>
                {banks.map((bank) => (
                  <SelectItem key={bank.id} value={bank.id}>
                    {bank.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={saving || !bankId || kept.length === 0}
              onClick={() => void handleSave()}
            >
              {saving && <Loader2 className="mr-2 h-3 w-3 animate-spin" />}
              {t('questions_save', { count: kept.length })}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('questions_no_permission')}</p>
        ))}
    </section>
  );
}
