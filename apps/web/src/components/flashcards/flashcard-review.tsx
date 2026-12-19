'use client';

import { Button } from '@studiq/ui';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useEffect, useRef } from 'react';
import { FlashcardFlip } from '@/components/flashcards/flashcard-flip';
import { cn } from '@/lib/utils';

export interface FlashcardReviewRatingLabels {
  again: string;
  hard: string;
  good: string;
  easy: string;
}

/** A rating's label, with the interval it schedules alongside it in muted text. */
function RatingText({ label, hint }: { label: string; hint?: string }) {
  return (
    <span className="flex items-baseline gap-1.5 leading-tight">
      <span>{label}</span>
      {hint && (
        <span className="text-xs font-normal text-muted-foreground max-sm:text-sm max-sm:text-foreground/75">
          {hint}
        </span>
      )}
    </span>
  );
}

export interface FlashcardReviewProps {
  /**
   * Card identity. A new value animates the outgoing card away and the next one
   * in. The session passes the card row id; the marketing preview passes the
   * fixture id, so a rated fixture leaves and the next mounts instead of swapping
   * content under the faces mid-fade.
   */
  cardKey: string;
  /**
   * The card faces. The session passes the product's markdown renderer; the
   * marketing preview passes fixture text. Keeping the renderer out of this
   * component keeps its module graph (and the landing bundle) off markdown and
   * KaTeX, which no marketing fixture needs.
   */
  front: ReactNode;
  back: ReactNode;
  isFlipped: boolean;
  onFlip: () => void;
  ariaLabel: string;
  /**
   * The reveal hint under the card. It keeps its line box on both sides of the
   * flip: only its paint is hidden while the answer is up. Removing the line
   * would move every line below it, and both callers stack more under the card.
   */
  hint: string;
  /** Caller-owned lines between the hint and the ratings: step, next review. */
  progress?: ReactNode;
  ratingLabels: FlashcardReviewRatingLabels;
  /**
   * The outcome of each rating, in muted text under its label (#1336). Absent where the buttons
   * carry no schedule: cram, a student who turned the hints off, the marketing preview.
   */
  ratingHints?: Partial<Record<1 | 2 | 3 | 4, string>>;
  /** 1 = again, 2 = hard, 3 = good, 4 = easy — the product's confidence levels. */
  onRate: (confidenceLevel: 1 | 2 | 3 | 4) => void;
  /**
   * Side the outgoing card leaves on, chosen by the rating the student gave.
   * Only meaningful when `cardKey` changes between renders.
   */
  exitDirection?: 'left' | 'right';
}

/**
 * The review card as the student faces it: the flip card, the reveal hint, the
 * caller's progress lines and the four rating buttons.
 *
 * It is presentation only. The study session owns the queue, the scheduling and
 * the batch write, and the marketing page renders the same component from fixture
 * data (DESIGN.md §Product imagery). Neither caller may grow behaviour here: the
 * point of the extraction is that both run the identical markup.
 */
export function FlashcardReview({
  cardKey,
  front,
  back,
  isFlipped,
  onFlip,
  ariaLabel,
  hint,
  progress,
  ratingLabels,
  ratingHints,
  onRate,
  exitDirection = 'right',
}: FlashcardReviewProps) {
  // Reduced motion drops the transforms in both directions: the outgoing card fades
  // where it stands instead of sliding off its rating's side, and the arriving one
  // fades in place instead of rotating up from 60px below.
  const reduceMotion = useReducedMotion() === true;

  /*
   * A rating disables all four buttons, because the next card arrives answer-down:
   * the button that had focus leaves the tab order with them and the browser drops
   * focus to <body> — once per card, for anyone rating with the keyboard or with the
   * 1–4 shortcuts. The card is the control that is enabled and meaningful on a card
   * the student has not revealed (Enter/Space reveals it), so a rating hands focus
   * back to it.
   *
   * A card that advances is replaced only after its exit animation, and
   * `onExitComplete` hands focus to the successor then. The effect below covers the
   * card that stays (cram's „stay” re-asks the same one). Neither fires on mount:
   * the session's first card had no answer to come back from and must not pull
   * focus.
   */
  const cardRef = useRef<HTMLFieldSetElement>(null);
  const previousCardKey = useRef(cardKey);
  const previousFlipped = useRef(isFlipped);

  useEffect(() => {
    const advanced = previousCardKey.current !== cardKey;
    const wasFlipped = previousFlipped.current;
    previousCardKey.current = cardKey;
    previousFlipped.current = isFlipped;
    if (isFlipped || advanced || !wasFlipped) return;
    cardRef.current?.focus({ preventScroll: true });
  }, [cardKey, isFlipped]);

  return (
    <>
      <AnimatePresence
        mode="wait"
        custom={exitDirection}
        // The first card is already on the page when it is served: animating it in
        // meant it mounted at `opacity: 0`, so the server render painted a gap and
        // a visitor without JS never saw a card at all. Later cards still enter.
        initial={false}
        onExitComplete={() => cardRef.current?.focus({ preventScroll: true })}
      >
        <motion.div
          key={cardKey}
          custom={exitDirection}
          variants={{
            // Under reduced motion the card only fades: no rotation, no travel.
            initial: (direction: string) =>
              reduceMotion
                ? { opacity: 0 }
                : {
                    rotate: -10,
                    y: 60,
                    opacity: 0,
                    transformOrigin: direction === 'left' ? 'left center' : 'right center',
                  },
            animate: (direction: string) =>
              reduceMotion
                ? { opacity: 1 }
                : {
                    rotate: 0,
                    y: 0,
                    opacity: 1,
                    transformOrigin: direction === 'left' ? 'left center' : 'right center',
                  },
            exit: (direction: string) =>
              reduceMotion
                ? { opacity: 0 }
                : {
                    rotate: direction === 'left' ? -15 : 15,
                    x: direction === 'left' ? -200 : 80,
                    opacity: 0,
                    transformOrigin: direction === 'left' ? 'left center' : 'right center',
                    transition: {
                      duration: direction === 'left' ? 0.2 : 0.15,
                      ease: [0.2, 0, 0, 1],
                    },
                  },
          }}
          initial="initial"
          animate="animate"
          exit="exit"
          transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
        >
          <FlashcardFlip
            ref={cardRef}
            isFlipped={isFlipped}
            onClick={onFlip}
            ariaLabel={ariaLabel}
            className="cursor-pointer max-h-[32rem]"
            front={
              <>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 flex items-center justify-center overflow-hidden"
                >
                  <div className="flex h-[200%] w-[200%] rotate-[45deg] flex-col items-center justify-center gap-y-16 opacity-[0.02]">
                    {Array.from({ length: 24 }).map((_, rowIndex) => (
                      <div
                        key={rowIndex}
                        className={cn(
                          'flex items-center gap-x-16',
                          rowIndex % 2 === 0 ? 'translate-x-8' : '',
                        )}
                      >
                        {Array.from({ length: 24 }).map((_col, colIndex) => (
                          <span
                            key={colIndex}
                            className="-rotate-45 text-5xl font-bold select-none"
                          >
                            ?
                          </span>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>

                <div className="relative z-10 flex w-full flex-1 items-center justify-center overflow-y-auto px-8 text-center text-2xl font-medium">
                  {front}
                </div>
              </>
            }
            back={
              <>
                <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden" />
                <div className="relative z-10 flex w-full flex-1 items-center justify-center overflow-y-auto px-8 text-center text-2xl font-medium">
                  {back}
                </div>
              </>
            }
          />
        </motion.div>
      </AnimatePresence>

      <p className={cn('text-center text-sm text-muted-foreground', isFlipped && 'invisible')}>
        {hint}
      </p>

      {progress}

      {/*
       * Each rating carries its hue in the edge and the fill; the words stay
       * foreground so the scale reads as one control group instead of four
       * coloured labels. Again and easy take the semantic tokens, which flip with
       * the theme. The two middle steps take the palette, because the token set
       * has a single warning hue and at its chroma amber and orange collapse into
       * the same ochre; one fixed shade cannot hold its edge on both surfaces, so
       * those two step with the theme as well (600 on paper, 400 on the dark
       * card). The fill stays translucent, so the surface shows through it.
       *
       * `ghost` carries `dark:hover:bg-accent/50` on a dark+hover stack that a
       * plain `hover:bg-*` cannot outrank, so the hover tint is declared twice.
       *
       * The buttons are in scale order (1 → 4) because that is what a listener
       * hears; the 2×2 keeps the hard half in the left column and the easy half
       * in the right, so each one is placed instead of left to auto-flow (which
       * would read 1, 3 / 2, 4 both ways).
       */}
      <div
        className={cn(
          'grid grid-cols-2 gap-2 transition-opacity duration-150',
          // On phones the ratings are full-bleed Kahoot-style blocks: a 2px gap
          // separates them, they reach the side and bottom edges, and they fill
          // the space left under the card.
          'max-sm:-mx-4 max-sm:-mb-4 max-sm:flex-1 max-sm:grid-rows-2 max-sm:gap-0.5',
          isFlipped ? '' : 'pointer-events-none opacity-30',
        )}
      >
        <Button
          variant="ghost"
          disabled={!isFlipped}
          className="col-start-1 row-start-1 border border-destructive/40 bg-destructive/8 text-foreground hover:bg-destructive/12 disabled:opacity-100 max-sm:h-auto max-sm:min-h-18 max-sm:rounded-none max-sm:border-0 max-sm:bg-destructive/40 max-sm:text-base max-sm:font-semibold max-sm:hover:bg-destructive/40 dark:hover:bg-destructive/12 dark:max-sm:hover:bg-destructive/40"
          onClick={() => onRate(1)}
          aria-label={ratingLabels.again}
          aria-description={ratingHints?.[1]}
          aria-keyshortcuts="1"
        >
          <RatingText label={ratingLabels.again} hint={ratingHints?.[1]} />
        </Button>
        <Button
          variant="ghost"
          disabled={!isFlipped}
          className="col-start-1 row-start-2 border border-orange-600/40 bg-orange-600/8 text-foreground hover:bg-orange-600/12 disabled:opacity-100 max-sm:h-auto max-sm:min-h-18 max-sm:rounded-none max-sm:border-0 max-sm:bg-orange-600/40 max-sm:text-base max-sm:font-semibold max-sm:hover:bg-orange-600/40 dark:border-orange-400/40 dark:bg-orange-400/8 dark:hover:bg-orange-400/12 dark:max-sm:bg-orange-500/40 dark:max-sm:hover:bg-orange-500/40"
          onClick={() => onRate(2)}
          aria-label={ratingLabels.hard}
          aria-description={ratingHints?.[2]}
          aria-keyshortcuts="2"
        >
          <RatingText label={ratingLabels.hard} hint={ratingHints?.[2]} />
        </Button>
        <Button
          variant="ghost"
          disabled={!isFlipped}
          className="col-start-2 row-start-1 border border-amber-600/40 bg-amber-600/8 text-foreground hover:bg-amber-600/12 disabled:opacity-100 max-sm:h-auto max-sm:min-h-18 max-sm:rounded-none max-sm:border-0 max-sm:bg-amber-400/45 max-sm:text-base max-sm:font-semibold max-sm:hover:bg-amber-400/45 dark:border-amber-400/40 dark:bg-amber-400/8 dark:hover:bg-amber-400/12 dark:max-sm:bg-amber-400/40 dark:max-sm:hover:bg-amber-400/40"
          onClick={() => onRate(3)}
          aria-label={ratingLabels.good}
          aria-description={ratingHints?.[3]}
          aria-keyshortcuts="3"
        >
          <RatingText label={ratingLabels.good} hint={ratingHints?.[3]} />
        </Button>
        <Button
          variant="ghost"
          disabled={!isFlipped}
          className="col-start-2 row-start-2 border border-success/40 bg-success/8 text-foreground hover:bg-success/12 disabled:opacity-100 max-sm:h-auto max-sm:min-h-18 max-sm:rounded-none max-sm:border-0 max-sm:bg-success/40 max-sm:text-base max-sm:font-semibold max-sm:hover:bg-success/40 dark:hover:bg-success/12 dark:max-sm:hover:bg-success/40"
          onClick={() => onRate(4)}
          aria-label={ratingLabels.easy}
          aria-description={ratingHints?.[4]}
          aria-keyshortcuts="4"
        >
          <RatingText label={ratingLabels.easy} hint={ratingHints?.[4]} />
        </Button>
      </div>
    </>
  );
}
