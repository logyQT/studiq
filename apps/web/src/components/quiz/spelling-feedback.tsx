'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import {
  closestSpelling,
  type CharOp,
  type VerdictKey,
  type WordOp,
} from '@studiq/server/lib/spelling';
import { cn } from '@/lib/utils';

const VERDICT_KEYS = {
  correct: 'verdict_correct',
  diacritics: 'verdict_diacritics',
  spacing: 'verdict_spacing',
  word_order: 'verdict_word_order',
  almost: 'verdict_almost',
  close: 'verdict_close',
  not_close: 'verdict_not_close',
} as const satisfies Record<VerdictKey, string>;

const TONE = {
  correct: {
    row: 'text-success',
    dot: 'bg-success',
  },
  amber: {
    row: 'text-warning',
    dot: 'bg-warning',
  },
  not_close: {
    row: 'text-muted-foreground',
    dot: 'bg-muted-foreground',
  },
} as const;

const HIGHLIGHT = {
  wrong:
    'rounded-[3px] border-b-[1.5px] border-dotted border-red-700 bg-red-500/10 px-0.5 text-red-700 dark:border-red-400 dark:bg-red-500/15 dark:text-red-300',
  right:
    'rounded-[3px] border-b-[1.5px] border-solid border-green-800 bg-green-500/10 px-0.5 text-green-800 dark:border-green-400 dark:bg-green-500/15 dark:text-green-300',
  soft: 'rounded-[3px] border-b-[1.5px] border-dashed border-amber-700 bg-amber-500/10 px-0.5 text-amber-800 dark:border-amber-400 dark:bg-amber-500/15 dark:text-amber-300',
} as const;

function highlighted(value: string, kind: keyof typeof HIGHLIGHT, key: number): ReactNode {
  return (
    <span key={key} className={HIGHLIGHT[kind]}>
      {value}
    </span>
  );
}

type HighlightKind = keyof typeof HIGHLIGHT;
type SlotKind = 'plain' | HighlightKind | null;

function opKinds(type: CharOp['type'] | WordOp['type']): { yours: SlotKind; correct: SlotKind } {
  switch (type) {
    case 'equal':
    case 'word-equal':
      return { yours: 'plain', correct: 'plain' };
    case 'diacritic':
    case 'word-diacritic':
    case 'word-split':
    case 'word-merge':
    case 'word-transpose':
      return { yours: 'soft', correct: 'soft' };
    case 'delete':
    case 'word-delete':
      return { yours: 'wrong', correct: null };
    case 'insert':
    case 'word-insert':
      return { yours: null, correct: 'right' };
    case 'replace':
    case 'transpose':
    case 'word-replace':
      return { yours: 'wrong', correct: 'right' };
    case 'word-similar':
      return { yours: 'soft', correct: 'soft' };
    default:
      return { yours: 'plain', correct: 'plain' };
  }
}

function renderOps(
  ops: readonly (CharOp | WordOp)[],
  separated: boolean,
  softEdits = false,
): { yours: ReactNode[]; correct: ReactNode[] } {
  const yours: ReactNode[] = [];
  const correct: ReactNode[] = [];

  ops.forEach((op, index) => {
    if (separated && index > 0) {
      yours.push(' ');
      correct.push(' ');
    }

    if ('charDiff' in op && op.charDiff) {
      const inner = renderOps(op.charDiff.ops, false);
      yours.push(inner.yours);
      correct.push(inner.correct);
      return;
    }

    let kinds = opKinds(op.type);
    if (softEdits) {
      const soft = (slot: SlotKind): SlotKind =>
        slot === null || slot === 'plain' ? slot : 'soft';
      kinds = { yours: soft(kinds.yours), correct: soft(kinds.correct) };
    }
    if (kinds.yours) {
      yours.push(kinds.yours === 'plain' ? op.from : highlighted(op.from, kinds.yours, index * 2));
    }
    if (kinds.correct) {
      correct.push(
        kinds.correct === 'plain' ? op.to : highlighted(op.to, kinds.correct, index * 2 + 1),
      );
    }
  });

  return { yours, correct };
}

export interface SpellingFeedbackProps {
  /** The typed answer; blank means there is no feedback card to render. */
  attempt: string | null | undefined;
  accepted: readonly string[];
  className?: string;
}

/**
 * One informational spelling signal: a plain-language closeness verdict and a comparison with
 * the closest accepted spelling. Colored highlights are enabled only when the analysis says the
 * comparison is readable. It never changes grading.
 */
export function SpellingFeedback({ attempt, accepted, className }: SpellingFeedbackProps) {
  const t = useTranslations('SpellingFeedback');
  const feedback = closestSpelling(attempt ?? '', accepted);
  if (!feedback) return null;

  const { analysis } = feedback;
  const tone = TONE[analysis.verdictTone];
  const panel = cn('rounded-lg border border-border/70 bg-muted/20 p-3 text-sm', className);

  if (analysis.verdictKey === 'correct') {
    return (
      <div className={panel}>
        <div
          className={cn('flex flex-wrap items-center gap-2 text-[13px] font-semibold', tone.row)}
        >
          <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden="true" />
          <span>{t(VERDICT_KEYS.correct)}</span>
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-success/40 bg-background text-[13px] font-bold text-success">
            ✓
          </span>
          <span className="text-lg font-medium tracking-[0.015em] text-foreground">
            {analysis.target}
          </span>
        </div>
      </div>
    );
  }

  let yours: ReactNode = analysis.attempt;
  let correct: ReactNode = analysis.target;
  if (analysis.showDiff) {
    const wordOps = analysis.ops[0]?.type.startsWith('word-') === true;
    const rendered = renderOps(
      analysis.ops,
      wordOps,
      analysis.verdictKey === 'spacing' && !wordOps,
    );
    yours = rendered.yours;
    correct = rendered.correct;
  }

  return (
    <div className={panel}>
      <div className={cn('mb-2 flex items-center gap-[7px] text-[13px] font-semibold', tone.row)}>
        <span className={cn('size-2 shrink-0 rounded-full', tone.dot)} aria-hidden="true" />
        <span>{t(VERDICT_KEYS[analysis.verdictKey])}</span>
      </div>
      <div className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-2">
        <span className="text-right text-[11px] font-semibold tracking-[0.06em] whitespace-nowrap text-muted-foreground uppercase select-none">
          {t('yours')}
        </span>
        <span className="text-lg leading-[1.6] tracking-[0.015em] break-words whitespace-pre-wrap text-muted-foreground">
          {yours}
        </span>
        <span className="text-right text-[11px] font-semibold tracking-[0.06em] whitespace-nowrap text-muted-foreground uppercase select-none">
          {t('correct')}
        </span>
        <span className="text-lg leading-[1.6] font-medium tracking-[0.015em] break-words whitespace-pre-wrap text-foreground">
          {correct}
        </span>
      </div>
    </div>
  );
}
