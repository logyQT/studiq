'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import { useApiMutation } from '@/hooks/use-api';
import { apiPost } from '@/lib/api';
import { flashcardKeys } from '@/lib/query-keys';

/** "Reset progress" of a deck: the confirmation state, its texts and the request (#1345). */
export function useResetDeckProgress(deckId: string, deckName: string, cardCount: number) {
  const t = useTranslations('DeckProgressReset');
  const [open, setOpen] = useState(false);
  const reset = useApiMutation({
    mutationFn: () =>
      apiPost<{ reset: number; resumed: number }>('/api/v1/flashcards/practice/reset', { deckId }),
    invalidateKeys: [...flashcardKeys.afterStudySession, ['flashcards', deckId]],
    onError: () => toast.error(t('failed')),
  });

  return {
    label: t('action'),
    ask: () => setOpen(true),
    dialog: {
      open,
      onOpenChange: setOpen,
      onConfirm: () =>
        reset.mutate(undefined, {
          onSuccess: (result) => {
            if (result.reset + result.resumed === 0) toast.info(t('nothing'));
            else toast.success(t('done'));
          },
        }),
      title: t('title', { deck: deckName }),
      description: t('description', { count: cardCount }),
      cancelText: t('cancel'),
      confirmText: t('confirm'),
    },
  };
}
