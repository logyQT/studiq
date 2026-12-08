'use client';

import { copiedQuizName } from '@studiq/server/lib/quiz-copy';
import { Button, Tooltip, TooltipContent, TooltipTrigger } from '@studiq/ui';
import { Copy } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useApiMutation } from '@/hooks/use-api';
import { apiPost } from '@/lib/api';
import { quizKeys } from '@/lib/query-keys';

interface CopyResult {
  quiz: { id: string };
  skippedCount: number;
}

/**
 * Copies a quiz and opens the copy in the builder (#1321). With `unsaved` it does not copy: it
 * stays focusable and says why.
 */
export function DuplicateQuizButton({
  quiz,
  unsaved = false,
}: {
  quiz: { id: string; name: string };
  unsaved?: boolean;
}) {
  const t = useTranslations('QuizDuplicate');
  const router = useRouter();
  const copy = useApiMutation<CopyResult, void>({
    mutationFn: () =>
      apiPost<CopyResult>(`/api/v1/teacher/quizzes/${quiz.id}/copy`, {
        name: copiedQuizName(quiz.name, t('label')),
      }),
    invalidateKeys: [quizKeys.all],
  });

  const duplicate = async () => {
    try {
      const { quiz: created, skippedCount } = await copy.mutateAsync();
      toast.success(t('done'));
      if (skippedCount > 0) toast.warning(t('skipped', { count: skippedCount }));
      router.push(`/edu/quizzes/${created.id}/edit`);
    } catch {
      toast.error(t('failed'));
    }
  };

  const button = (
    <Button
      variant="outline"
      size="sm"
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      disabled={copy.isPending}
      aria-disabled={unsaved || undefined}
      aria-label={t('action_named', { name: quiz.name })}
      onClick={() => {
        if (!unsaved) void duplicate();
      }}
    >
      <Copy aria-hidden="true" className="mr-1 h-4 w-4" /> {t('action')}
    </Button>
  );

  if (!unsaved) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{t('unsaved')}</TooltipContent>
    </Tooltip>
  );
}
