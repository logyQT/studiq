'use client';

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@studiq/ui';
import { ArrowLeft, CheckCircle2, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type MissedCard, SessionMissedCards } from '@/components/flashcards/session-missed-cards';

interface SessionSummaryData {
  cardsStudied: number;
  cardsCorrect: number;
  durationMs: number;
  mode: string;
}

interface SessionSummaryDialogProps {
  data: SessionSummaryData;
  /** The session ended because the queue has no cards left — nothing can be re-run. */
  queueExhausted?: boolean;
  /** Given for a review session only: a cram round keeps no list of misses. */
  missed?: { cards: MissedCard[]; onCram: () => void };
  onPracticeAgain?: () => void;
  /** Which page "back" leads to, when it is not the one of `data.mode`. */
  backMode?: 'review';
  onBackToSetup: () => void;
}

const SESSION_MODES = ['review', 'cram', 'quick'] as const;

type SessionModeKey = (typeof SESSION_MODES)[number];

/** The summary payload carries the mode as a plain string; only known keys have labels. */
function isSessionModeKey(value: string): value is SessionModeKey {
  return SESSION_MODES.some((mode) => mode === value);
}

export function SessionSummaryDialog({
  data,
  queueExhausted = false,
  missed,
  onPracticeAgain,
  backMode,
  onBackToSetup,
}: SessionSummaryDialogProps) {
  const t = useTranslations('AppFlashcardSessionPage');
  const modeKey = isSessionModeKey(data.mode) ? data.mode : 'review';
  const practiceAgainLabel = t(`practice_again_${modeKey}` as const);
  const backLabel = t(`back_${backMode ?? modeKey}` as const);
  const showPracticeAgain = Boolean(onPracticeAgain) && !queueExhausted;

  const percentage =
    data.cardsStudied > 0 ? Math.round((data.cardsCorrect / data.cardsStudied) * 100) : 0;

  const totalSeconds = Math.round(data.durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  const cardsPerMinute =
    data.durationMs > 0 ? ((data.cardsStudied / data.durationMs) * 60_000).toFixed(1) : '0';

  return (
    <Dialog open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader className="text-center">
          <DialogTitle className="text-2xl">{t('session_complete_title')}</DialogTitle>
          <DialogDescription>
            {t('session_result', { correct: data.cardsCorrect, total: data.cardsStudied })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-4 py-4">
          <p
            className="text-5xl font-bold"
            // The tokens are OKLCH, so an `hsl()` wrapper is invalid CSS. A percentage
            // is a verdict rather than a chart series, so it takes the semantic pair.
            style={{ color: percentage >= 70 ? 'var(--success)' : 'var(--destructive)' }}
          >
            {percentage}%
          </p>

          <Badge variant="secondary">
            {data.mode === 'cram' ? t('mode_practice') : t('mode_study')}
          </Badge>
        </div>

        <div className="grid grid-cols-2 gap-4 text-center">
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t('summary_cards_studied')}</p>
            <p className="text-xl font-semibold">
              {data.cardsCorrect}/{data.cardsStudied}
            </p>
          </div>
          <div className="rounded-lg border p-3">
            <p className="text-xs text-muted-foreground">{t('summary_duration')}</p>
            <p className="text-xl font-semibold">
              {minutes}:{seconds.toString().padStart(2, '0')}
            </p>
          </div>
          <div className="rounded-lg border p-3 col-span-2">
            <p className="text-xs text-muted-foreground">{t('summary_cards_per_minute')}</p>
            <p className="text-xl font-semibold">{cardsPerMinute}</p>
          </div>
        </div>

        {missed && <SessionMissedCards cards={missed.cards} onCram={missed.onCram} />}

        {queueExhausted && (
          <Alert className="border-emerald-500/30 bg-emerald-500/5">
            <CheckCircle2 className="text-emerald-500" />
            <AlertTitle>{t('all_caught_up')}</AlertTitle>
            <AlertDescription>{t('all_caught_up_desc')}</AlertDescription>
          </Alert>
        )}

        <DialogFooter className="flex justify-center gap-3 sm:justify-center">
          {showPracticeAgain && (
            <Button variant="outline" onClick={onPracticeAgain}>
              <RotateCcw className="mr-2 h-4 w-4" /> {practiceAgainLabel}
            </Button>
          )}
          <Button onClick={onBackToSetup}>
            <ArrowLeft className="mr-2 h-4 w-4" /> {backLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
