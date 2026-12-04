'use client';

import { copiedQuizName } from '@studiq/server/lib/quiz-copy';
import { Button } from '@studiq/ui';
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

/** Copies a quiz and opens the copy in the builder (#1321). */
export function DuplicateQuizButton({
  quiz,
  disabled = false,
}: {
  quiz: { id: string; name: string };
  disabled?: boolean;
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

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={disabled || copy.isPending}
      aria-label={t('action_named', { name: quiz.name })}
      onClick={() => void duplicate()}
    >
      <Copy aria-hidden="true" className="mr-1 h-4 w-4" /> {t('action')}
    </Button>
  );
}
