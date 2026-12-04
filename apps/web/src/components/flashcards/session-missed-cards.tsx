'use client';

import { Button } from '@studiq/ui';
import { Brain } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { MarkdownRenderer } from '@/components/shared/markdown-renderer';

export interface MissedCard {
  id: string;
  front: string;
}

interface SessionMissedCardsProps {
  cards: MissedCard[];
  onCram: () => void;
}

/** The cards a review session got wrong (Again or Hard), with a side-effect-free drill of them. */
export function SessionMissedCards({ cards, onCram }: SessionMissedCardsProps) {
  const t = useTranslations('AppFlashcardSessionPage');

  if (cards.length === 0) {
    return <p className="text-center text-sm text-muted-foreground">{t('missed_none')}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">
          {t('missed_title', { count: cards.length })}
        </summary>
        <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
          {cards.map((card) => (
            <li key={card.id} className="text-sm">
              {/* The markdown renders blocks, which `line-clamp` does not count: cap the height. */}
              <div className="max-h-10 overflow-hidden">
                <MarkdownRenderer content={card.front} />
              </div>
            </li>
          ))}
        </ul>
      </details>
      <Button variant="secondary" onClick={onCram}>
        <Brain data-icon="inline-start" /> {t('missed_cram', { count: cards.length })}
      </Button>
    </div>
  );
}
