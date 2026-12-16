'use client';

import { Badge, Card } from '@studiq/ui';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import type { useTranslations } from 'next-intl';
import { memo } from 'react';
import { QuizActionMenu } from '@/components/quizzes/quiz-action-menu';
import { CardOpenButton } from '@/components/shared/card-open-button';
import { CardPanel } from '@/components/shared/card-panel';
import { CardRow } from '@/components/shared/card-row';
import { formatDate, formatDateTime } from '@/lib/datetime';

/** One saved quiz as the teacher list reads it: the row plus its live item count. */
export interface QuizRow {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  created_by: string;
  quiz_questions: { count: number }[];
}

interface QuizCardProps {
  quiz: QuizRow;
  basePath: string;
  canManage: boolean;
  canDelete: boolean;
  t: ReturnType<typeof useTranslations>;
}

/**
 * A saved quiz in the collection grid. It uses the same card anatomy as a deck
 * or a bank: the glyph, the name, the description, the question count and the
 * update date, the open affordance, and the shared action menu in the card's
 * corner (#1844). The card itself opens the quiz page, so the row behaves like
 * every other collection row.
 */
export const QuizCard = memo(
  function QuizCardContent({ quiz, basePath, canManage, canDelete, t }: QuizCardProps) {
    const router = useRouter();
    const locale = useLocale();
    const href = `${basePath}/${quiz.id}`;
    const questionCount = quiz.quiz_questions[0]?.count ?? 0;

    const open = () => router.push(href);
    // The menu's dialogs are portaled but stay in this card's React tree, so a
    // click inside them would reach the card and navigate. The wrapper owns the
    // boundary for the trigger and every dialog (#1844).
    const menu = (className?: string) => (
      <div role="presentation" onClick={(event) => event.stopPropagation()}>
        <QuizActionMenu quiz={quiz} canDelete={canDelete} className={className} />
      </div>
    );

    return (
      <Card
        className="group cursor-pointer flex flex-col h-full overflow-hidden transition-[box-shadow,border-color] sm:hover:shadow-lg sm:hover:border-primary/40 max-sm:py-0 min-w-0 p-0"
        onClick={open}
      >
        <CardRow
          id={quiz.id}
          title={quiz.name}
          count={t('questions', { count: questionCount })}
          glyph="quiz"
          extras={
            <span className="truncate text-[11px] text-muted-foreground/80">
              {formatDate(quiz.updated_at, locale)}
            </span>
          }
          isSelecting={false}
          isSelected={false}
          onToggleSelect={() => {}}
          menu={menu('-mr-1')}
          openHref={href}
        />

        <CardPanel
          id={quiz.id}
          title={quiz.name}
          glyph="quiz"
          isSelecting={false}
          isSelected={false}
          onToggleSelect={() => {}}
          menu={
            <div className="hover-capable:opacity-0 group-hover:opacity-100 transition-opacity shrink-0 -mr-2">
              {menu()}
            </div>
          }
        >
          <div className="mt-3 mb-4 flex-1">
            {quiz.description && (
              <p className="text-sm text-muted-foreground/90 leading-relaxed line-clamp-2">
                {quiz.description}
              </p>
            )}
          </div>

          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Badge
                variant="secondary"
                className="bg-secondary/50 text-secondary-foreground hover:bg-secondary/70 border-transparent shadow-none font-medium px-2.5 py-0.5"
              >
                {t('questions', { count: questionCount })}
              </Badge>
              <span className="truncate text-xs text-muted-foreground">
                {t('last_updated', { date: formatDateTime(quiz.updated_at, locale) })}
              </span>
            </div>

            <CardOpenButton
              canUpdate={canManage}
              manageLabel={t('common_manage')}
              readLabel={t('common_view')}
              onOpen={open}
            />
          </div>
        </CardPanel>
      </Card>
    );
  },
  (prev, next) =>
    prev.quiz.id === next.quiz.id &&
    prev.quiz.name === next.quiz.name &&
    prev.quiz.description === next.quiz.description &&
    prev.quiz.updated_at === next.quiz.updated_at &&
    prev.quiz.quiz_questions[0]?.count === next.quiz.quiz_questions[0]?.count &&
    prev.canManage === next.canManage &&
    prev.canDelete === next.canDelete &&
    // A new translator means the locale changed: re-render the copy (#634).
    prev.t === next.t,
);
